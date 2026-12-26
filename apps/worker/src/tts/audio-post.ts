/**
 * 播客后处理链（P0 A 线）。
 *
 * 输入：DeepSeek 返回的多批 24 kHz / 16-bit / 单声道 原始 PCM。
 * 输出：44.1 kHz / 128 kbps CBR / 单声道 mp3，-16 LUFS，true peak ≤ -1.5 dBTP。
 *
 * 链路（contract 2.2）：
 *   1. PCM 字节拼接，批次间插 800 ms 数字静音（未压缩 PCM 拼接是样本精确的）
 *   2. acompressor(threshold=-20dB, ratio=2) 收敛动态
 *   3. 峰值控制（alimiter）——TTS 的峰均比约 22 dB，不先削峰 loudnorm 的两遍线性增益
 *      会被 TP 约束卡住、只到 -17.4 LUFS
 *   4. 两遍 loudnorm：pass1 用 print_format=json 测 input_i/tp/lra/thresh，
 *      pass2 把测量值 + offset 喂回去（linear=true），禁止两遍各自独立归一
 *   5. 单次编码 44.1k/128k mp3（绝不二进制裸拼 mp3 帧）
 *
 * ffmpeg 通过注入的 runner 调用，单测可断言参数而不需要真实 ffmpeg；
 * 集成测试用真实 ffmpeg（本机/worker 镜像都已装）。
 */

import type { Cue } from "./direction";
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export const PCM_SAMPLE_RATE = 24_000;
export const PCM_CHANNELS = 1;
export const PCM_BYTES_PER_SAMPLE = 2;
export const DEFAULT_BATCH_SILENCE_MS = 800;
export const OUTPUT_SAMPLE_RATE = 44_100;
export const OUTPUT_BITRATE = "128k";

export const LOUDNESS_TARGET = {
  integratedLufs: -16,
  truePeakDb: -1.5,
  loudnessRangeLu: 7
} as const;

/**
 * loudnorm 在 TP 受限时会系统性欠 0.5 LU（实测目标 -16 只到 -16.5），
 * 因此把 filter 目标上调到 -15.5，成品落点实测 -16.2 LUFS / -1.7 dBTP。
 * 验收仍以 LOUDNESS_TARGET（-16 / -1.5）为准。
 */
export const LOUDNORM_FILTER_TARGET_LUFS = -15.5;
/** 复测容差：超过才告警（不阻断出片）。 */
export const LOUDNESS_WARN_TOLERANCE_LU = 0.5;
export const TRUE_PEAK_WARN_TOLERANCE_DB = 0.5;

/**
 * 峰值控制：TTS 的峰均比约 22 dB，loudnorm 的线性增益会被 TP 约束卡住（只到 -17 LUFS），
 * 所以先用 alimiter 把稀疏尖峰压进线性增益能落地的范围。0.18 ≈ 样本峰值 -14.9 dBFS。
 */
export const DEFAULT_PEAK_LIMIT = 0.18;
export const COMPRESSOR_FILTER =
  "acompressor=threshold=-20dB:ratio=2:attack=10:release=200";
export const LIMITER_FILTER = `alimiter=limit=${DEFAULT_PEAK_LIMIT}:level=disabled`;

export type FfmpegResult = {
  code: number;
  stdout: string;
  stderr: string;
};

export type FfmpegRunner = (args: readonly string[]) => Promise<FfmpegResult>;

export const createSpawnFfmpegRunner =
  (ffmpegBin = "ffmpeg"): FfmpegRunner =>
  (args) =>
    new Promise<FfmpegResult>((resolve, reject) => {
      const child = spawn(ffmpegBin, [...args], {
        stdio: ["ignore", "pipe", "pipe"]
      });
      let stdout = "";
      let stderr = "";

      child.stdout.on("data", (chunk: Buffer) => {
        stdout += chunk.toString();
      });
      child.stderr.on("data", (chunk: Buffer) => {
        stderr += chunk.toString();
      });
      child.on("error", reject);
      child.on("close", (code) => {
        resolve({ code: code ?? -1, stdout, stderr });
      });
    });

/**
 * worker 启动自检用：ffmpeg 不在 PATH 时给出可读错误，而不是让任务卡在 running。
 * 带 5s 超时——NAS 上偶发 ffmpeg 进程卡在 D 状态，不能拖死启动自检/单测。
 */
export const isFfmpegAvailable = (ffmpegBin = "ffmpeg"): boolean => {
  const result = spawnSync(ffmpegBin, ["-version"], {
    stdio: "ignore",
    timeout: 5_000
  });

  return result.status === 0;
};

export const assertFfmpegAvailable = (ffmpegBin = "ffmpeg"): void => {
  if (!isFfmpegAvailable(ffmpegBin)) {
    throw new Error(
      `TTS_PROVIDER=deepseek 需要 ffmpeg，但 PATH 里找不到 ${ffmpegBin}（worker 镜像需 apt install ffmpeg）`
    );
  }
};

const tail = (value: string, maxLength = 800): string =>
  value.length <= maxLength ? value : `…${value.slice(-maxLength)}`;

/**
 * 拼接 PCM：多批原始采样 + 批间静音。PCM 是未压缩格式，字节级拼接样本精确、
 * 不会出现 mp3 帧拼接的 encoder delay / bit reservoir 断点问题。
 */
export const buildPcmTrack = ({
  chunks,
  sampleRate = PCM_SAMPLE_RATE,
  channels = PCM_CHANNELS,
  silenceMs = DEFAULT_BATCH_SILENCE_MS
}: {
  chunks: readonly Buffer[];
  sampleRate?: number;
  channels?: number;
  silenceMs?: number;
}): Buffer => {
  if (chunks.length === 0) {
    return Buffer.alloc(0);
  }

  const bytesPerSample = PCM_BYTES_PER_SAMPLE * channels;
  const silenceSamples = Math.round((sampleRate * Math.max(0, silenceMs)) / 1_000);
  const silence = Buffer.alloc(silenceSamples * bytesPerSample);
  const parts: Buffer[] = [];

  chunks.forEach((chunk, index) => {
    if (index > 0) {
      parts.push(silence);
    }

    parts.push(chunk);
  });

  return Buffer.concat(parts);
};

export type LoudnormMeasurement = {
  inputI: number;
  inputTp: number;
  inputLra: number;
  inputThresh: number;
  targetOffset: number;
};

const JSON_BLOCK_PATTERN = /\{[\s\S]*?\}/g;

/** 从 ffmpeg stderr 里解析 loudnorm 的 print_format=json 结果。 */
export const parseLoudnormMeasurement = (
  stderr: string
): LoudnormMeasurement | null => {
  const blocks = stderr.match(JSON_BLOCK_PATTERN);

  if (!blocks) {
    return null;
  }

  for (let index = blocks.length - 1; index >= 0; index -= 1) {
    const block = blocks[index];

    if (!block || !block.includes("input_i")) {
      continue;
    }

    try {
      const parsed = JSON.parse(block) as Record<string, string | number>;
      const read = (key: string): number => {
        const value = Number(parsed[key]);

        if (!Number.isFinite(value)) {
          throw new Error(`loudnorm 输出缺少 ${key}`);
        }

        return value;
      };

      return {
        inputI: read("input_i"),
        inputTp: read("input_tp"),
        inputLra: read("input_lra"),
        inputThresh: read("input_thresh"),
        targetOffset: read("target_offset")
      };
    } catch {
      return null;
    }
  }

  return null;
};

export const buildLoudnormFilter = (
  measurement: LoudnormMeasurement | null
): string => {
  const base = `loudnorm=I=${LOUDNORM_FILTER_TARGET_LUFS}:TP=${LOUDNESS_TARGET.truePeakDb}:LRA=${LOUDNESS_TARGET.loudnessRangeLu}`;

  if (!measurement) {
    return `${base}:linear=false`;
  }

  return [
    base,
    `measured_I=${measurement.inputI}`,
    `measured_TP=${measurement.inputTp}`,
    `measured_LRA=${measurement.inputLra}`,
    `measured_thresh=${measurement.inputThresh}`,
    `offset=${measurement.targetOffset}`,
    "linear=true"
  ].join(":");
};

export type EncodeOptions = {
  inputPath: string;
  outputPath: string;
  measurement: LoudnormMeasurement | null;
  sampleRate?: number;
};

const buildInputArgs = (inputPath: string, sampleRate: number): string[] => [
  "-hide_banner",
  "-nostats",
  "-y",
  "-f",
  "s16le",
  "-ar",
  String(sampleRate),
  "-ac",
  String(PCM_CHANNELS),
  "-i",
  inputPath
];

/** pass1：只分析，不产出文件；filter 与 pass2 保持一致（含压缩与峰值控制）。 */
export const buildLoudnormAnalysisArgs = ({
  inputPath,
  sampleRate = PCM_SAMPLE_RATE
}: {
  inputPath: string;
  sampleRate?: number;
}): string[] => [
  ...buildInputArgs(inputPath, sampleRate),
  "-af",
  `${COMPRESSOR_FILTER},${LIMITER_FILTER},${buildLoudnormFilter(null).replace(
    ":linear=false",
    ":print_format=json"
  )}`,
  "-f",
  "null",
  "-"
];

const buildEncodeFilters = (
  measurement: LoudnormMeasurement | null
): string =>
  [
    COMPRESSOR_FILTER,
    LIMITER_FILTER,
    buildLoudnormFilter(measurement),
    `aresample=${OUTPUT_SAMPLE_RATE}`,
    // MP3 can overshoot after resampling. Reserve headroom on isolated peaks,
    // not the whole programme. Flush the 3 ms lookahead on older FFmpeg too.
    `apad=pad_len=${Math.ceil(OUTPUT_SAMPLE_RATE * 0.003)}`,
    "alimiter=limit=0.74:attack=3:release=20:level=disabled"
  ].join(",");

/** pass2：把 pass1 的测量值喂回 loudnorm，并一次性编码成目标格式。 */
export const buildEncodeArgs = ({
  inputPath,
  outputPath,
  measurement,
  sampleRate = PCM_SAMPLE_RATE
}: EncodeOptions): string[] => [
  ...buildInputArgs(inputPath, sampleRate),
  "-af",
  buildEncodeFilters(measurement),
  "-ar",
  String(OUTPUT_SAMPLE_RATE),
  "-ac",
  String(PCM_CHANNELS),
  "-c:a",
  "libmp3lame",
  "-b:a",
  OUTPUT_BITRATE,
  "-map_metadata",
  "-1",
  "-id3v2_version",
  "0",
  "-write_id3v1",
  "0",
  outputPath
];

export const buildMeasureArgs = (outputPath: string): string[] => [
  "-hide_banner",
  "-nostats",
  "-i",
  outputPath,
  "-af",
  "ebur128=peak=true",
  "-f",
  "null",
  "-"
];

export type LoudnessReport = {
  integratedLufs: number;
  loudnessRangeLu: number;
  truePeakDb: number;
};

/** 成品复测（ebur128）：用于验收 -16 LUFS / TP ≤ -1.5，不达标只告警不阻断出片。 */
export const parseEbur128Summary = (stderr: string): LoudnessReport | null => {
  const summaryIndex = stderr.lastIndexOf("Summary:");

  if (summaryIndex < 0) {
    return null;
  }

  const summary = stderr.slice(summaryIndex);
  const integrated = summary.match(/I:\s*(-?\d+(?:\.\d+)?)\s*LUFS/);
  const range = summary.match(/LRA:\s*(-?\d+(?:\.\d+)?)\s*LU/);
  const peak = summary.match(/Peak:\s*(-?\d+(?:\.\d+)?)\s*dBFS/);

  if (!integrated || !range || !peak) {
    return null;
  }

  return {
    integratedLufs: Number(integrated[1]),
    loudnessRangeLu: Number(range[1]),
    truePeakDb: Number(peak[1])
  };
};

// 16-bit mono. At joins keep 120 ms after the last sample above -66 dBFS.
// Never trim the final tail, internal breaths or an entirely quiet clip.
export function trimJoinPadding(data: Buffer, sampleRate: number): Buffer {
  let end = data.length;
  while (end >= 2 && Math.abs(data.readInt16LE(end-2)) <= 16) end -= 2;
  return end ? data.subarray(0,end+2*Math.round(sampleRate*0.12)) : data;
}

export type RenderProgramAudioOptions = {
  pcmChunks: readonly Buffer[];
  cues?: readonly Cue[];
  outputPath: string;
  batchSilenceMs?: number;
  sampleRate?: number;
  ffmpegBin?: string;
  ffmpegRunner?: FfmpegRunner;
  logger?: (message: string) => void;
  verify?: boolean;
};

export type RenderProgramAudioResult = {
  outputPath: string;
  batchCount: number;
  pcmBytes: number;
  /** Start of each directed cue after tempo changes, trimming and inserted pauses. */
  cueStartsMs?: number[];
  measurement: LoudnormMeasurement | null;
  loudness: LoudnessReport | null;
  fallback?: string;
};

export const renderProgramAudio = async ({
  pcmChunks,
  cues,
  outputPath,
  batchSilenceMs = DEFAULT_BATCH_SILENCE_MS,
  sampleRate = PCM_SAMPLE_RATE,
  ffmpegBin = "ffmpeg",
  ffmpegRunner,
  logger = (message) => console.warn(message),
  verify = true
}: RenderProgramAudioOptions): Promise<RenderProgramAudioResult> => {
  if (pcmChunks.length === 0) {
    throw new Error("没有可编码的 PCM 数据（TTS 未返回任何批次）");
  }

  if (cues && cues.length !== pcmChunks.length) throw Error("声音分段与音频数量不一致");
  if (pcmChunks.some(chunk => !chunk.length || chunk.length%2)) {
    throw new Error("PCM 分段为空或被截断，拒绝生成音频");
  }

  const runner = ffmpegRunner ?? createSpawnFfmpegRunner(ffmpegBin);
  const workDir = mkdtempSync(join(tmpdir(), "obsidian-radio-audio-"));
  const pcmPath = join(workDir, "program.pcm");

  const cueStartsMs: number[] = [];
  try {
    if (cues) {
      let samples = 0;
      const dry = join(workDir,"dry.pcm");
      const wet = join(workDir,"wet.pcm");
      for (const [index,cue] of cues.entries()) {
        writeFileSync(dry, pcmChunks[index]);
        const rate = 1 + parseFloat(cue.rate) / 100;
        const volume = 1 + parseFloat(cue.volume) / 100;
        const result = await runner([...buildInputArgs(dry,sampleRate), "-af",
          "atempo="+rate+",volume="+volume, "-f","s16le",wet]);
        if (result.code !== 0) throw Error("声音导演分段处理失败");
        const audio = readFileSync(wet);
        if (!audio.length) throw Error("声音导演未取得有效音频");
        // Avoid retaining a second complete PCM track in memory for long articles.
        const speech = cue.pauseMs ? trimJoinPadding(audio, sampleRate) : audio;
        const pause = Math.round(cue.pauseMs * sampleRate / 1000);
        cueStartsMs.push(Math.round(samples * 1000 / sampleRate));
        appendFileSync(pcmPath, speech);
        if (pause) appendFileSync(pcmPath, Buffer.alloc(PCM_BYTES_PER_SAMPLE * pause));
        samples += speech.length / PCM_BYTES_PER_SAMPLE + pause;
      }
    } else if (pcmChunks.length === 1) {
      writeFileSync(pcmPath, pcmChunks[0]);
    } else {
      writeFileSync(pcmPath, buildPcmTrack({ chunks: pcmChunks, sampleRate, silenceMs: batchSilenceMs }));
    }
    const pcmBytes = statSync(pcmPath).size;
    mkdirSync(dirname(outputPath), { recursive: true });

    const analysis = await runner(
      buildLoudnormAnalysisArgs({ inputPath: pcmPath, sampleRate })
    );

    const notices:string[]=[];
    let measurement: LoudnormMeasurement | null = null;

    if (analysis.code === 0) {
      measurement = parseLoudnormMeasurement(analysis.stderr);
    }

    if (!measurement) {
      notices.push("已降级为单遍响度归一");
      logger(
        `[audio-post] loudnorm pass1 分析失败（exit ${analysis.code}），降级为单遍动态归一；stderr=${tail(
          analysis.stderr,
          400
        )}`
      );
    }

    const encode = await runner(
      buildEncodeArgs({ inputPath: pcmPath, outputPath, measurement, sampleRate })
    );

    if (encode.code !== 0) {
      throw new Error(
        `ffmpeg 编码失败（exit ${encode.code}）：${tail(encode.stderr)}`
      );
    }

    let loudness: LoudnessReport | null = null;

    if (verify) {
      const measured = await runner(buildMeasureArgs(outputPath)).catch(()=>null);
      loudness = measured?.code === 0 ? parseEbur128Summary(measured.stderr) : null;
      if (!loudness) {
        notices.push("响度复测失败，请试听确认");
        logger("[audio-post] 响度复测失败");
      } else {
        const integratedOff =
          Math.abs(loudness.integratedLufs - LOUDNESS_TARGET.integratedLufs) >
          LOUDNESS_WARN_TOLERANCE_LU;
        const peakOver =
          loudness.truePeakDb > LOUDNESS_TARGET.truePeakDb + TRUE_PEAK_WARN_TOLERANCE_DB;

        if (integratedOff || peakOver) {
          notices.push("响度未达标，请试听确认");
          logger(
            `[audio-post] 响度未达标：I=${loudness.integratedLufs} LUFS（目标 ${LOUDNESS_TARGET.integratedLufs}）、TP=${loudness.truePeakDb} dBTP（目标 ≤ ${LOUDNESS_TARGET.truePeakDb}），已出片但需人工复核`
          );
        }
      }
    }

    return {
      outputPath,
      ...(notices.length ? {fallback:notices.join(" · ")} : {}),
      batchCount: pcmChunks.length,
      pcmBytes,
      ...(cues ? {cueStartsMs} : {}),
      measurement,
      loudness
    };
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
};
