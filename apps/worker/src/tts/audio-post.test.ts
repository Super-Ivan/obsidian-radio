import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import {
  DEFAULT_PEAK_LIMIT,
  LOUDNORM_FILTER_TARGET_LUFS,
  buildEncodeArgs,
  buildLoudnormAnalysisArgs,
  buildPcmTrack,
  isFfmpegAvailable,
  parseEbur128Summary,
  parseLoudnormMeasurement,
  renderProgramAudio,
  type FfmpegResult,
  type FfmpegRunner
} from "./audio-post";

const analysisStderr = `[Parsed_loudnorm_0 @ 0x1] frame data
{
\t"input_i" : "-27.79",
\t"input_tp" : "-5.08",
\t"input_lra" : "2.30",
\t"input_thresh" : "-38.07",
\t"output_i" : "-17.63",
\t"output_tp" : "-1.50",
\t"output_lra" : "2.30",
\t"output_thresh" : "-27.91",
\t"normalization_type" : "dynamic",
\t"target_offset" : "1.63"
}`;

const ebur128Stderr = (integrated: number, peak: number) => `
[Parsed_ebur128_0 @ 0x1] Summary:

  Integrated loudness:
    I:         ${integrated} LUFS
    Threshold: -35.9 LUFS

  Loudness range:
    LRA:         2.7 LU
              Threshold: -46.1 LUFS
              LRA low:   -28.2 LUFS
              LRA high:  -24.2 LUFS

  True peak:
    Peak:       ${peak} dBFS
`;

const ok = (stderr = ""): FfmpegResult => ({ code: 0, stdout: "", stderr });

type FakeRunner = {
  runner: FfmpegRunner;
  calls: string[][];
};

const createFakeRunner = (responses: FfmpegResult[]): FakeRunner => {
  const calls: string[][] = [];
  const queue = [...responses];

  const runner: FfmpegRunner = async (args) => {
    calls.push([...args]);

    return queue.shift() ?? ok();
  };

  return { runner, calls };
};

const lastFilter = (args: string[]): string => {
  const index = args.indexOf("-af");

  return args[index + 1] ?? "";
};

const workDir = mkdtempSync(join(tmpdir(), "obsidian-radio-audio-test-"));

afterAll(() => {
  rmSync(workDir, { recursive: true, force: true });
});

describe("buildPcmTrack", () => {
  it("concatenates batches with sample-exact digital silence", () => {
    const first = Buffer.from([1, 2, 3, 4]);
    const second = Buffer.from([5, 6, 7, 8, 9, 10]);
    const track = buildPcmTrack({
      chunks: [first, second],
      sampleRate: 1_000,
      silenceMs: 100
    });

    const silenceBytes = Math.round((1_000 * 100) / 1_000) * 2;

    expect(track.length).toBe(first.length + silenceBytes + second.length);
    expect(track.subarray(0, first.length)).toEqual(first);
    expect(track.subarray(first.length, first.length + silenceBytes)).toEqual(
      Buffer.alloc(silenceBytes)
    );
    expect(track.subarray(first.length + silenceBytes)).toEqual(second);
  });

  it("returns an empty buffer for no chunks", () => {
    expect(buildPcmTrack({ chunks: [] }).length).toBe(0);
  });
});

describe("ffmpeg argument construction", () => {
  it("analyses 24k mono s16le PCM and prints loudnorm JSON", () => {
    const args = buildLoudnormAnalysisArgs({ inputPath: "/tmp/program.pcm" });

    expect(args).toContain("-f");
    expect(args).toContain("s16le");
    expect(args).toContain("24000");
    expect(args).toContain("/tmp/program.pcm");
    expect(args.slice(-3)).toEqual(["-f", "null", "-"]);

    const filters = lastFilter(args);

    expect(filters).toContain("acompressor=threshold=-20dB:ratio=2");
    expect(filters).toContain(`alimiter=limit=${DEFAULT_PEAK_LIMIT}`);
    expect(filters).toContain(
      `loudnorm=I=${LOUDNORM_FILTER_TARGET_LUFS}:TP=-1.5:LRA=7`
    );
    expect(filters).toContain("print_format=json");
  });

  it("feeds pass1 measurements into pass2 and encodes 44.1k/128k mono mp3", () => {
    const measurement = {
      inputI: -27.79,
      inputTp: -5.08,
      inputLra: 2.3,
      inputThresh: -38.07,
      targetOffset: 1.63
    };
    const args = buildEncodeArgs({
      inputPath: "/tmp/program.pcm",
      outputPath: "/tmp/out.mp3",
      measurement
    });

    const filters = lastFilter(args);

    expect(filters).toContain("measured_I=-27.79");
    expect(filters).toContain("measured_TP=-5.08");
    expect(filters).toContain("measured_LRA=2.3");
    expect(filters).toContain("measured_thresh=-38.07");
    expect(filters).toContain("offset=1.63");
    expect(filters).toContain("linear=true");
    expect(filters).toContain("aresample=44100,apad=pad_len=133,alimiter=limit=0.74:attack=3:release=20:level=disabled");
    expect(filters).not.toContain("print_format=json");

    expect(args).toContain("libmp3lame");
    expect(args).toContain("128k");
    expect(args).toContain("44100");
    expect(args.at(-1)).toBe("/tmp/out.mp3");
    expect(args.join(" ")).not.toMatch(/write_xing/i);
  });

  it("falls back to single-pass dynamic loudnorm without measurements", () => {
    const args = buildEncodeArgs({
      inputPath: "/tmp/program.pcm",
      outputPath: "/tmp/out.mp3",
      measurement: null
    });

    const filters = lastFilter(args);

    expect(filters).toContain("linear=false");
    expect(filters).not.toContain("measured_I=");
  });

  it("keeps the calibrated loudnorm target so the mp3 lands near -16 LUFS", () => {
    const args = buildEncodeArgs({
      inputPath: "/tmp/program.pcm",
      outputPath: "/tmp/out.mp3",
      measurement: null
    });

    const filters = lastFilter(args);

    // loudnorm 在 TP 受限时系统性欠 0.5 LU，filter 目标上调到 -15.5 以落到 -16.2 实测值
    expect(filters).toContain("loudnorm=I=-15.5");
    expect(LOUDNORM_FILTER_TARGET_LUFS).toBe(-15.5);
  });
});

describe("measurement parsing", () => {
  it("parses loudnorm pass1 JSON", () => {
    expect(parseLoudnormMeasurement(analysisStderr)).toEqual({
      inputI: -27.79,
      inputTp: -5.08,
      inputLra: 2.3,
      inputThresh: -38.07,
      targetOffset: 1.63
    });
  });

  it("returns null for garbage or missing fields", () => {
    expect(parseLoudnormMeasurement("no json here")).toBeNull();
    expect(parseLoudnormMeasurement('{"input_i": "oops"}')).toBeNull();
  });

  it("parses the ebur128 summary used for verification", () => {
    expect(parseEbur128Summary(ebur128Stderr(-16.1, -1.6))).toEqual({
      integratedLufs: -16.1,
      loudnessRangeLu: 2.7,
      truePeakDb: -1.6
    });
    expect(parseEbur128Summary("nothing")).toBeNull();
  });
});

describe("renderProgramAudio", () => {
  it("runs analysis → encode → verify and skips correction when on target", async () => {
    const fake = createFakeRunner([
      ok(analysisStderr),
      ok(),
      ok(ebur128Stderr(-16.1, -1.6))
    ]);

    const result = await renderProgramAudio({
      pcmChunks: [Buffer.alloc(2_400 * 2), Buffer.alloc(2_400 * 2)],
      outputPath: join(workDir, "on-target.mp3"),
      ffmpegRunner: fake.runner,
      logger: () => undefined
    });

    expect(fake.calls).toHaveLength(3);
    expect(result.measurement?.inputI).toBe(-27.79);
    expect(result.loudness).toEqual({
      integratedLufs: -16.1,
      loudnessRangeLu: 2.7,
      truePeakDb: -1.6
    });
    expect(result.batchCount).toBe(2);
    expect(result.fallback).toBeUndefined();
  });

  it("reports unavailable verification even when the encoder succeeded",async()=>{
    for(const verify of [ok("unreadable"),{code:1,stdout:"",stderr:"internal detail"}]){
      const fake = createFakeRunner([ok(analysisStderr),ok(),verify]);
      const result=await renderProgramAudio({
        pcmChunks:[Buffer.alloc(1000)], outputPath:join(workDir,"unverified.mp3"),
        ffmpegRunner:fake.runner, logger:()=>undefined
      });
      expect(result.fallback).toBe("响度复测失败，请试听确认");
    }
  });

  it("degrades on a thrown verifier and on peak overshoot", async () => {
    const normal = createFakeRunner([ok(analysisStderr), ok(), ok(ebur128Stderr(-16, -0.2))]);
    const common = {pcmChunks:[Buffer.alloc(200)],outputPath:join(workDir,"warning.mp3"),logger:()=>undefined};
    expect((await renderProgramAudio({...common,ffmpegRunner:normal.runner})).fallback).toContain("响度未达标");
    let i=0;
    const throws:FfmpegRunner=async()=>{
      if(++i===3)throw Error("hidden details");
      return ok(analysisStderr);
    };
    expect((await renderProgramAudio({...common,ffmpegRunner:throws})).fallback).toBe("响度复测失败，请试听确认");
  });

  it("warns but still returns audio when loudness is off target", async () => {
    const warnings: string[] = [];
    const fake = createFakeRunner([
      ok(analysisStderr),
      ok(),
      ok(ebur128Stderr(-18.2, -1.7))
    ]);

    const result = await renderProgramAudio({
      pcmChunks: [Buffer.alloc(2_400 * 2)],
      outputPath: join(workDir, "off-target.mp3"),
      ffmpegRunner: fake.runner,
      logger: (message) => warnings.push(message)
    });

    expect(fake.calls).toHaveLength(3);
    expect(result.loudness?.integratedLufs).toBe(-18.2);
    expect(warnings.join("\n")).toContain("响度未达标");
    expect(result.fallback).toContain("响度未达标");
  });

  it("degrades to single-pass normalisation when pass1 analysis fails", async () => {
    const warnings: string[] = [];
    const fake = createFakeRunner([{ code: 1, stdout: "", stderr: "boom" }, ok()]);

    const result = await renderProgramAudio({
      pcmChunks: [Buffer.alloc(1_000)],
      outputPath: join(workDir, "fallback.mp3"),
      ffmpegRunner: fake.runner,
      verify: false,
      logger: (message) => warnings.push(message)
    });

    expect(result.measurement).toBeNull();
    expect(lastFilter(fake.calls[1] as string[])).toContain("linear=false");
    expect(warnings.join("\n")).toContain("降级");
  });

  it("throws a readable error when encoding fails", async () => {
    const fake = createFakeRunner([
      ok(analysisStderr),
      { code: 1, stdout: "", stderr: "encoder exploded" }
    ]);

    await expect(
      renderProgramAudio({
        pcmChunks: [Buffer.alloc(1_000)],
        outputPath: join(workDir, "broken.mp3"),
        ffmpegRunner: fake.runner,
        verify: false,
        logger: () => undefined
      })
    ).rejects.toThrow(/ffmpeg 编码失败.*encoder exploded/s);
  });

  it("refuses to render without PCM data", async () => {
    await expect(
      renderProgramAudio({
        pcmChunks: [],
        outputPath: join(workDir, "empty.mp3"),
        ffmpegRunner: createFakeRunner([]).runner,
        logger: () => undefined
      })
    ).rejects.toThrow(/没有可编码的 PCM/);
  });
});

const hasFfmpeg =
  isFfmpegAvailable() &&
  spawnSync("ffprobe", ["-version"], { stdio: "ignore", timeout: 5_000 }).status === 0;

describe.runIf(hasFfmpeg)("renderProgramAudio (real ffmpeg)", () => {
  const sampleRate = 24_000;

  const createFixturePcm = (seconds = 6): Buffer => {
    const samples = seconds * sampleRate;
    const buffer = Buffer.alloc(samples * 2);
    let seed = 987_654_321;

    const random = () => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;

      return seed / 2_147_483_648;
    };

    for (let index = 0; index < samples; index += 1) {
      const secondsPosition = index / sampleRate;
      const syllabic = Math.sin(2 * Math.PI * 3 * secondsPosition) > 0;
      const base = (random() * 2 - 1) * (syllabic ? 0.12 : 0.002);
      // 每 0.5 秒一个稀疏尖峰，模拟 TTS 的高峰均比
      const spike = index % 12_000 === 0 ? (random() > 0.5 ? 0.85 : -0.85) : 0;
      const value = Math.max(-1, Math.min(1, base + spike));

      buffer.writeInt16LE(Math.round(value * 32_767), index * 2);
    }

    return buffer;
  };

  const readProbe = (path: string) => {
    const probe = spawnSync(
      "ffprobe",
      [
        "-v",
        "error",
        "-select_streams",
        "a:0",
        "-show_entries",
        "stream=sample_rate,channels,bit_rate",
        "-of",
        "default=nw=1",
        path
      ],
      { encoding: "utf8", timeout: 15_000 }
    );

    return Object.fromEntries(
      probe.stdout
        .trim()
        .split(/\r?\n/)
        .map((line) => line.split("=") as [string, string])
    );
  };

  it("marks cues using processed audio, including trimmed silence and speed", async () => {
    const cue = {phase:"body" as const,text:"示例",pauseMs:350,rate:"+25%",volume:"+0%"};
    const part = Buffer.concat([createFixturePcm(2),Buffer.alloc(24000)]);
    const result = await renderProgramAudio({
      pcmChunks:[part,part], cues:[cue,{...cue,pauseMs:0}],
      outputPath:join(workDir,"position.mp3"),logger:()=>undefined
    });
    expect(result.cueStartsMs?.[0]).toEqual(0);
    // 2s at 1.25x, then up to 120ms of tail and the 350ms preset pause.
    expect(result.cueStartsMs?.[1]).toBeGreaterThan(1900);
    expect(result.cueStartsMs?.[1]).toBeLessThan(2150);
  },120_000);

  it("produces 44.1k/128k mono mp3 within the loudness target", async () => {
    const outputPath = join(workDir, "real-render.mp3");
    const fixture = createFixturePcm(6);

    const result = await renderProgramAudio({
      pcmChunks: [fixture.subarray(0, fixture.length / 2), fixture.subarray(fixture.length / 2)],
      outputPath,
      logger: () => undefined
    });

    expect(existsSync(outputPath)).toBe(true);
    expect(statSync(outputPath).size).toBeGreaterThan(10_000);
    expect(readFileSync(outputPath).subarray(0, 2).toString("hex")).not.toBe("0000");

    const stream = readProbe(outputPath);

    expect(stream.sample_rate).toBe("44100");
    expect(stream.channels).toBe("1");
    expect(stream.bit_rate).toBe("128000");

    expect(result.loudness).not.toBeNull();
    expect(Math.abs((result.loudness?.integratedLufs ?? -99) + 16)).toBeLessThanOrEqual(1);
    expect(result.loudness?.truePeakDb ?? 0).toBeLessThanOrEqual(-1);

    // 一次真实渲染必然经历 pass1 分析，并写出单个 mp3 文件（不是裸拼帧）。
    expect(result.measurement).not.toBeNull();
  }, 120_000);
});
