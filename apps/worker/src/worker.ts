import { resolveProgramVoice } from "@obsidian-radio/core/src/voice";
import Database from "better-sqlite3";
import { spawn } from "node:child_process";
import { isDirection,planDirection,type Direction } from "./tts/direction";
import { directedBatches } from "./tts/directed-batches";
import { tmpdir } from "node:os";
import { mkdirSync,mkdtempSync,readFileSync,rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  createDatabaseClient,
  createRepositories,
  type JobRow,
  type ProgramRow
} from "@obsidian-radio/db/src/index";
import {
  composeBroadcastScript,
  createDisplaySummarySnippet,
  markdownToPlainText,
  parseContentBlocks,
  planSingleNarration,
  parseMarkdownNote
} from "@obsidian-radio/core/src/index";
import {
  DEFAULT_BATCH_SILENCE_MS,
  assertFfmpegAvailable, isFfmpegAvailable,
  renderProgramAudio,
  type FfmpegRunner
} from "./tts/audio-post";
import {
  createDeepSeekTtsClient,
  extractPcmPayload,
  resolveDeepSeekTtsConfig,
  resolveTtsProvider,
  splitIntoBatches,
  type FetchLike
} from "./tts/deepseek";

type RunningJob = JobRow & { status: "running" };
type CompletedJob = JobRow & { status: "completed" };
type FailedJob = JobRow & { status: "failed" };
type ClaimNextJob = () => Promise<RunningJob | null>;
type PersistCompletedJob = (job: CompletedJob) => Promise<CompletedJob>;
import { canSchedule, defaults, covers, editorId, editScript, voiceProvider } from "@obsidian-radio/core/src/editor";
import { resolveVaultScope } from "@obsidian-radio/core/src/vault";
type WorkerRepositories = ReturnType<typeof createRepositories>;
type PersistedTranscript = NonNullable<ProgramRow["transcript"]>;

type UploadPayload = {
  id?: string;
  filename?: string;
  content?: string;
};

export type SynthesisSegment = {
  text: string;
  rate?: string;
  volume?: string;
  pitch?: string;
};

type GenerationPayload = {
  direction?: Direction;
  editor?: string;
  scheduledSource?: string;
  deliveryId?: string;
  consent?: string;
  programId?: string;
  mode?: "daily" | "interactive";
  mood?: string;
  theme?: string;
  voice?: string;
  uploads?: UploadPayload[];
};

export type SynthesizeProgramAudioInput = {
  direction?: Direction;
  programId: string;
  title: string;
  summary: string;
  scriptText: string;
  segments: SynthesisSegment[];
  voice?: string;
};

export type SynthesizeProgramAudioResult = {
  fallback?: string;
  audioUrl: string;
};

export type SynthesizeProgramAudio = (
  input: SynthesizeProgramAudioInput
) => Promise<SynthesizeProgramAudioResult>;

export type RunGenerationCycleOptions = {
  synthesizeProgramAudio?: SynthesizeProgramAudio;
};

const extractSourceSnippet = (uploads: UploadPayload[] | undefined) => {
  const content = uploads
    ?.map((upload) => upload.content?.trim() ?? "")
    .filter(Boolean)
    .join("\n\n");
  const plainText = createDisplaySummarySnippet(content, { maxLength: 140 });

  if (!plainText) {
    return null;
  }

  return plainText;
};

const extractSourcePlainText = (uploads: UploadPayload[] | undefined) => {
  const content = uploads
    ?.map((upload) => upload.content?.trim() ?? "")
    .filter(Boolean)
    .join("\n\n");

  if (!content) {
    return null;
  }

  const plainText = content
    .split(/\r?\n/)
    .map((line) => line.replace(/^#+\s*/, "").trim())
    .filter(Boolean)
    .join(" ");

  if (plainText.length === 0) {
    return null;
  }

  return plainText;
};

const createProgramTitle = (payload: GenerationPayload) => {
  if (payload.mode === "interactive") {
    return payload.theme ? `即时节目：${payload.theme}` : "即时节目";
  }

  return "今日节目";
};

const createProgramSummary = (payload: GenerationPayload) => {
  const descriptor = payload.mode === "daily" ? "每日收听节目" : "即时收听节目";
  const mood = payload.mood ? `${payload.mood}风格的` : "";
  const theme = payload.theme ? `，主题是“${payload.theme}”` : "";
  const sourceSnippet = extractSourceSnippet(payload.uploads);

  if (sourceSnippet) {
    return `${mood}${descriptor}${theme}。内容摘要：${sourceSnippet}`;
  }

  return `${mood}${descriptor}${theme}。当前可先进行中文语音预听。`;
};

function extractScriptPlainText(title: string, summary: string, payload: GenerationPayload) {
  const primaryUpload = payload.uploads?.[0];

  if (!primaryUpload?.content) {
    return summary;
  }

  return extractSourceParagraphs(title, payload).join("\n\n");
}

const createProgramScript = (title: string, summary: string, payload: GenerationPayload) => {
  const primaryUpload = payload.uploads?.[0];

  if (primaryUpload?.content) {
    const parsed = parseMarkdownNote({
      sourcePath: primaryUpload.filename ?? `${title}.md`,
      rawMarkdown: primaryUpload.content
    });

    return composeBroadcastScript({
      title,
      mode: payload.mode === "daily" ? "daily" : "interactive",
      noteTitle: parsed.title,
      plainText: extractScriptPlainText(title, summary, payload)
    });
  }

  return composeBroadcastScript({
    title,
    mode: payload.mode === "daily" ? "daily" : "interactive",
    noteTitle: title,
    plainText: summary
  });
};

const estimateSegmentDurationSeconds = (text: string) => {
  const normalizedLength = text.replace(/\s+/g, "").length;

  return Math.max(3, Math.ceil(normalizedLength / 6));
};

const sentenceBoundaryPattern = /[^。！？!?；;]+[。！？!?；;]?/g;
const emphasisSignalPatterns = [
  "更重要的是",
  "真正的问题是",
  "关键在于",
  "核心在于",
  "真正值得注意的是",
  "换句话说",
  "归根结底",
  "但问题是"
].map((phrase) => new RegExp(phrase));
const headingSignalPattern =
  /^(第[一二三四五六七八九十百千万0-9]+|[一二三四五六七八九十]+、|[0-9]+[.)．、]|首先|其次|最后|一是|二是|三是)/;

const ensureTerminalPunctuation = (text: string) =>
  /[。！？!?；;]$/.test(text) ? text : `${text}。`;

const splitParagraphIntoSentenceGroups = (paragraph: string) => {
  const normalizedParagraph = paragraph.trim();

  if (!normalizedParagraph) {
    return [];
  }

  if (normalizedParagraph.replace(/\s+/g, "").length <= 72) {
    return [ensureTerminalPunctuation(normalizedParagraph)];
  }

  const sentences =
    normalizedParagraph.match(sentenceBoundaryPattern)?.map((sentence) => sentence.trim()).filter(Boolean) ??
    [normalizedParagraph];
  const groups: string[] = [];
  let currentGroup = "";

  for (const sentence of sentences) {
    const candidate = currentGroup ? `${currentGroup}${sentence}` : sentence;

    if (candidate.replace(/\s+/g, "").length > 72 && currentGroup) {
      groups.push(ensureTerminalPunctuation(currentGroup.trim()));
      currentGroup = sentence;
      continue;
    }

    currentGroup = candidate;
  }

  if (currentGroup) {
    groups.push(ensureTerminalPunctuation(currentGroup.trim()));
  }

  return groups;
};

const splitTranscriptSegments = (scriptText: string) => {
  const paragraphs = scriptText
    .split(/\n{2,}/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean);

  const groupedParagraphs = paragraphs.flatMap(splitParagraphIntoSentenceGroups);

  return groupedParagraphs.length > 0 ? groupedParagraphs : [scriptText.trim()].filter(Boolean);
};

const normalizeSourceParagraph = (rawParagraph: string) =>
  markdownToPlainText(rawParagraph)
    .replace(/\r?\n/g, " ")
    .replace(/^\[(?:x|X|\s)\]\s+/, "")
    .replace(/\s+([,.;:!?])/g, "$1")
    .replace(/\s+/g, " ")
    .trim();

const splitMarkdownParagraphs = (content: string) => content.split(/\r?\n\r?\n+/);

const extractSourceParagraphs = (title: string, payload: GenerationPayload) => {
  const primaryUpload = payload.uploads?.[0];

  if (!primaryUpload?.content) {
    return [extractSourcePlainText(payload.uploads) ?? title];
  }

  const parsedSource = parseMarkdownNote({
    sourcePath: primaryUpload.filename ?? `${title}.md`,
    rawMarkdown: primaryUpload.content
  });
  const paragraphs = splitMarkdownParagraphs(primaryUpload.content).map(normalizeSourceParagraph).filter(Boolean);
  const contentParagraphs =
    paragraphs.length > 1 && paragraphs[0] === parsedSource.title ? paragraphs.slice(1) : paragraphs;

  return contentParagraphs.length > 0 ? contentParagraphs : [parsedSource.plainText || title];
};

const buildTranscript = (
  title: string,
  payload: GenerationPayload,
  scriptText: string
): PersistedTranscript => {
  const primaryUpload = payload.uploads?.[0];
  const parsedSource = primaryUpload?.content
    ? parseMarkdownNote({
        sourcePath: primaryUpload.filename ?? `${title}.md`,
        rawMarkdown: primaryUpload.content
      })
    : null;
  const sourceTitle = parsedSource?.title ?? payload.theme ?? title;
  const sourceSegments = extractSourceParagraphs(title, payload);
  const sourceText = sourceSegments.join("\n\n");
  const spokenSegments = splitTranscriptSegments(scriptText);

  return {
    fullScript: scriptText,
    sourceTitle,
    // v1.0 does not have per-word timestamps from TTS, so the transcript is
    // stored as coarse segment pairs and the web player aligns them approximately.
    segments: spokenSegments.map((spokenText, index) => {
      const sourceIndex =
        sourceSegments.length === 1
          ? 0
          : Math.min(
              sourceSegments.length - 1,
              Math.floor((index * sourceSegments.length) / spokenSegments.length)
            );

      return {
        index,
        spokenText,
        sourceText: sourceSegments[sourceIndex] ?? sourceText,
        estimatedDurationSeconds: estimateSegmentDurationSeconds(spokenText)
      };
    })
  };
};

const buildStructuredNarration = (
  title: string,
  summary: string,
  payload: GenerationPayload
): { scriptText: string; transcript: PersistedTranscript } => {
  const primaryUpload = payload.uploads?.[0];
  const sourcePath = primaryUpload?.filename ?? `${title}.md`;
  const rawMarkdown = primaryUpload?.content ?? summary;
  const parsedSource = parseMarkdownNote({
    sourcePath,
    rawMarkdown
  });
  const plan = planSingleNarration({
    title: parsedSource.title || payload.theme || title,
    blocks: parseContentBlocks(rawMarkdown)
  });

  if (plan.segments.length === 0) {
    const scriptText = createProgramScript(title, summary, payload);
    return {
      scriptText,
      transcript: buildTranscript(title, payload, scriptText)
    };
  }

  return {
    scriptText: plan.fullScript,
    transcript: {
      fullScript: plan.fullScript,
      sourceTitle: parsedSource.title || payload.theme || title,
      segments: plan.segments.map((segment, index) => ({
        index,
        spokenText: segment.spokenText,
        sourceText: segment.sourceText,
        estimatedDurationSeconds: estimateSegmentDurationSeconds(segment.spokenText),
        sourceBlockIds: segment.sourceBlockIds,
        strategy: segment.strategy
      }))
    }
  };
};

const buildNarration = (
  title: string,
  summary: string,
  payload: GenerationPayload
): { scriptText: string; transcript: PersistedTranscript } => {
  if (process.env.OBSIDIAN_RADIO_NARRATION_MODE === "legacy") {
    const scriptText = createProgramScript(title, summary, payload);
    return {
      scriptText,
      transcript: buildTranscript(title, payload, scriptText)
    };
  }

  return buildStructuredNarration(title, summary, payload);
};

const isEmphasisSegment = (text: string) =>
  emphasisSignalPatterns.some((pattern) => pattern.test(text)) || /[？?！!]$/.test(text.trim());

const isHeadingLikeSegment = (text: string) => headingSignalPattern.test(text.trim());

export const buildSynthesisSegments = (source: string | PersistedTranscript): SynthesisSegment[] => {
  const lines = typeof source === "string"
    ? splitTranscriptSegments(source)
    : source.segments.map(segment => segment.spokenText);
  return lines.map((line, index) => {
    const text = ensureTerminalPunctuation(line.trim());
    const isOpening = index === 0 && text.startsWith("今天这期");

    if (isOpening) {
      return {
        text,
        rate: "-6%",
        pitch: "+0Hz",
        volume: "+0%"
      };
    }

    if (isEmphasisSegment(text)) {
      return {
        text,
        rate: "-3%",
        pitch: "+8Hz",
        volume: "+0%"
      };
    }

    if (isHeadingLikeSegment(text)) {
      return {
        text,
        rate: "-4%",
        pitch: "+0Hz",
        volume: "+0%"
      };
    }

    return {
      text,
      rate: "-1%",
      pitch: "+0Hz",
      volume: "+0%"
    };
  });
};

export const defaultStorageRoot = fileURLToPath(
  new URL("../../../data/storage", import.meta.url)
);

const resolveStorageRoot = (env: NodeJS.ProcessEnv = process.env): string =>
  env.OBSIDIAN_RADIO_STORAGE_ROOT ?? env.STORAGE_ROOT ?? defaultStorageRoot;

const createEdgeTtsSynthesizer = ({
  env=process.env, storageRoot=resolveStorageRoot(env), ffmpegBin=env.FFMPEG_BIN?.trim() || "ffmpeg"
}: DeepSeekSynthesizerOptions): SynthesizeProgramAudio => {
  const pythonBin = env.EDGE_TTS_PYTHON_BIN ?? env.PYTHON_BIN ?? "python";

  const helperPath = fileURLToPath(new URL("../scripts/edge_tts_synthesize.py", import.meta.url));

  return async ({ programId, scriptText, segments, voice, direction }) => {
    const cues = isDirection(direction) ? planDirection(scriptText,direction) : undefined;
    const pcm = !!cues && isFfmpegAvailable(ffmpegBin);
    const audioDir = join(storageRoot, "audio");
    const outputPath = join(audioDir, `${programId}.mp3`);

    mkdirSync(audioDir, { recursive: true });

    const temp = pcm ? mkdtempSync(join(tmpdir(),"radio-edge-")) : undefined;
    const raw = temp ? join(temp,"speech.pcm") : outputPath;
    let reduced = false;
    let warning:string|undefined;
    try {
      await new Promise<void>((resolve, reject) => {
        const child = spawn(pythonBin, ["-u", helperPath], {
          env:{...process.env,FFMPEG_BIN:ffmpegBin},
          stdio: ["pipe", "pipe", "pipe"]
        });
        let stderr = "";

        child.stdout.on("data", () => { reduced = true; });
        child.stderr.on("data", (chunk: Buffer | string) => {
          stderr += chunk.toString();
        });
        child.on("error", reject);
        child.on("close", (code) => {
          if (code === 0) {
            resolve();
            return;
          }

          reject(new Error(stderr.trim() || `edge-tts exited with code ${code ?? "unknown"}`));
        });
        child.stdin.on("error",reject);
        child.stdin.write(
          JSON.stringify({
            output: raw,
            pcm,
            text: scriptText,
            voice: resolveProgramVoice(voice, env),
            segments:cues??segments
          })
        );
        child.stdin.end();
      });

      if (pcm) warning=(await renderProgramAudio({pcmChunks:[readFileSync(raw)],outputPath,ffmpegBin})).fallback;
    } finally {
      if(temp) rmSync(temp,{recursive:true,force:true});
    }
    return {
      ...(cues && (reduced || !pcm || warning) ? {fallback:[
        ...(warning ? [warning] : []),
        ...(!pcm ? ["缺少 FFmpeg，未添加额外停顿或响度归一"] : []),
        ...(reduced ? ["部分片段使用默认语速和音量"] : [])
      ].join(" · ")} : {}),
      audioUrl: `/media/audio/${programId}.mp3`
    };
  };
};

export type DeepSeekSynthesizerOptions = {
  env?: NodeJS.ProcessEnv;
  storageRoot?: string;
  ffmpegBin?: string;
  ffmpegRunner?: FfmpegRunner;
  fetchImpl?: FetchLike;
  logger?: (message: string) => void;
};

/**
 * DeepSeek TTS 产线（TTS_PROVIDER=deepseek）：
 * 常规分批保持 800 ms 间隔。导演模式在本地处理 PCM 的节奏、力度和停连。
 * 不向 DeepSeek 发送 rate、pitch 等不支持的参数。
 */
export const createDeepSeekSynthesizer = ({
  env = process.env,
  storageRoot = resolveStorageRoot(env),
  ffmpegBin = env.FFMPEG_BIN?.trim() || "ffmpeg",
  ffmpegRunner,
  fetchImpl,
  logger = (message) => console.warn(message)
}: DeepSeekSynthesizerOptions = {}): SynthesizeProgramAudio => {
  return async ({ programId, segments, voice, direction, scriptText }) => {
    const config = resolveDeepSeekTtsConfig({ env });
    if (voice === "stella" || voice === "tide") config.voiceId = voice;
    const cues=isDirection(direction) ? directedBatches(scriptText,direction) : undefined;
    const batches = cues?.map(cue=>cue.text) ?? splitIntoBatches(segments.map((segment) => segment.text));

    if (batches.length === 0) {
      throw new Error("播报稿为空，DeepSeek TTS 没有可合成的文本");
    }

    assertFfmpegAvailable(ffmpegBin);

    const client = createDeepSeekTtsClient(config, { fetchImpl, onWarning: logger });
    const pcmChunks: Buffer[] = [];
    let detectedSampleRate: number | undefined;

    for (const [index, text] of batches.entries()) {
      try {
        const extracted = extractPcmPayload(await client.synthesize(text));

        if (
          extracted.detectedSampleRate !== undefined &&
          extracted.detectedSampleRate !== 24_000
        ) {
          logger(
            `[worker] DeepSeek TTS 返回 ${extracted.detectedSampleRate} Hz（约定 24000 Hz），将按实际采样率编码`
          );
        }

        if (detectedSampleRate !== undefined && detectedSampleRate !== (extracted.detectedSampleRate ?? 24000)) {
          throw Error("分段采样率不一致，无法处理");
        }
        detectedSampleRate = detectedSampleRate ?? extracted.detectedSampleRate ?? 24000;
        pcmChunks.push(extracted.pcm);
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        throw new Error(
          `DeepSeek TTS 第 ${index + 1}/${batches.length} 批失败：${reason}`
        );
      }
    }

    const audioDir = join(storageRoot, "audio");
    const outputPath = join(audioDir, `${programId}.mp3`);

    mkdirSync(audioDir, { recursive: true });

    const rendered = await renderProgramAudio({
      pcmChunks,
      cues,
      outputPath,
      sampleRate: detectedSampleRate ?? 24_000,
      batchSilenceMs: DEFAULT_BATCH_SILENCE_MS,
      ffmpegBin,
      ffmpegRunner,
      logger
    });

    console.log(
      `[worker] deepseek tts: ${rendered.batchCount} 批 / ${rendered.pcmBytes} bytes PCM → ${outputPath}`
    );

    const fallback = [
      rendered.fallback,
      cues?.some(c => c.turnMerged) && "长段中的转折保留分段，未单独调整语速、力度与停顿"
    ].filter(Boolean).join(" · ");
    return {
      ...(fallback ? {fallback} : {}),
      audioUrl: `/media/audio/${programId}.mp3`
    };
  };
};

export const createConfiguredSynthesizer = (
  options: DeepSeekSynthesizerOptions = {}
): SynthesizeProgramAudio => {
  const env = options.env ?? process.env;

  return resolveTtsProvider(env) === "deepseek"
    ? createDeepSeekSynthesizer({ ...options, env })
    : createEdgeTtsSynthesizer(options);
};

export const defaultDbPath = fileURLToPath(
  new URL("../../../obsidian-radio.sqlite", import.meta.url)
);

export const processQueuedJob = async (job: RunningJob): Promise<CompletedJob> => {
  const updatedAt = new Date().toISOString();

  return {
    ...job,
    status: "completed",
    updatedAt
  };
};

export const processFailedJob = async (job: RunningJob): Promise<FailedJob> => {
  const updatedAt = new Date().toISOString();

  return {
    ...job,
    status: "failed",
    updatedAt
  };
};

export const runWorkerLoop = async (
  claimNextJob: ClaimNextJob,
  persistCompletedJob: PersistCompletedJob
): Promise<CompletedJob | null> => {
  const nextJob = await claimNextJob();

  if (!nextJob) {
    return null;
  }

  const completedJob = await processQueuedJob(nextJob);
  return persistCompletedJob(completedJob);
};

export const runGenerationCycle = async (
  repositories: WorkerRepositories,
  ownerId: string,
  options: RunGenerationCycleOptions = {}
): Promise<CompletedJob | null> => {
  const claimedJob = await repositories.jobs.claimNext(ownerId);

  if (!claimedJob) {
    return null;
  }

  const payload = claimedJob.payload as GenerationPayload;
  try {
    if (typeof payload.programId !== "string") throw new Error("任务缺少节目 ID");
    if ((payload.uploads?.length ?? 0) > 1) {
      throw new Error("旧版多篇任务需要按篇重新入队");
    }
    const title = createProgramTitle(payload);
    let summary = createProgramSummary(payload);
    const policy = repositories.preferences.get(ownerId, "editor", defaults);
    const source = payload.uploads?.[0];
    const path = source?.id?.startsWith("vault:") ? source.filename : undefined;
    const stillAllowed = path && covers(path,resolveVaultScope((await repositories.settings.get(ownerId)).eligibleFolders));
    if ((payload.scheduledSource && (!stillAllowed || !canSchedule(policy,payload.scheduledSource))) ||
        (payload.consent && payload.consent !== voiceProvider())) throw Error("语音授权已变更");
    if (path && !payload.consent && !payload.scheduledSource)
      throw Error("旧版笔记任务需要重新授权");
    function checkDelivery() {
      if(!payload.deliveryId)return false;
      const event=repositories.delivery.current(ownerId,payload.deliveryId);
      const device=event && repositories.delivery.device(ownerId,event.source_id);
      if(!event?.document?.allow_voice || !device || device.revoked || device.voice!==voiceProvider() ||
          source?.id!=="push:"+event.event_id || source.content!==event.document.body) throw Error("投递授权或版本已失效");
      return !!event.document.allow_edit && device.editor===payload.editor;
    }
    const deliveryEditor=checkDelivery();
    const plain = payload.deliveryId ? source?.content??"" : source?.content ? parseMarkdownNote({sourcePath:"",rawMarkdown:source.content}).plainText : "";
    const current = !!(payload.consent || payload.scheduledSource);
    if (current && !plain) throw Error("没有可朗读的正文");
    let scriptText:string;
    let transcript:PersistedTranscript;
    if (current) {
      let edited:string|null = null;
      if (payload.editor && payload.editor === editorId(policy,ownerId) &&
          (payload.deliveryId ? deliveryEditor : path ? stillAllowed && covers(path,policy.editFolders) : source?.id?.startsWith("rss:") ? policy.editRss : policy.editUploads)) {
        edited = await editScript(policy,ownerId,plain);
        summary = (edited ? "AI 编辑 · " + policy.model : "原文朗读 · AI 编辑不可用") + " · " + summary;
      }
      scriptText = edited ?? plain;
      transcript = {fullScript:scriptText,sourceTitle:payload.theme||title,
        segments:splitTranscriptSegments(scriptText).map((spokenText,index)=>({
          index,spokenText,sourceText:edited?"":spokenText,
          estimatedDurationSeconds:estimateSegmentDurationSeconds(spokenText)
        }))};
    } else {
      ({scriptText, transcript} = buildNarration(title, summary, payload));
    }
    checkDelivery();
    if (payload.scheduledSource && !canSchedule(repositories.preferences.get(ownerId,"editor",defaults),payload.scheduledSource))
      throw Error("定时合成授权已撤销");
    const synthesize = options.synthesizeProgramAudio ?? createConfiguredSynthesizer();
    const direction = isDirection(payload.direction) ? payload.direction : undefined;
    const audio = await synthesize({
      programId: payload.programId,
      title,
      summary,
      scriptText,
      ...(direction ? {direction} : {}),
      segments: direction ? planDirection(scriptText,direction) : buildSynthesisSegments(transcript),
      voice: payload.voice
    });
    if(audio.fallback) summary=audio.fallback+" · "+summary;
    const completed = await processQueuedJob(claimedJob);
    await repositories.generations.finish(completed, { summary, audioUrl: audio.audioUrl, transcript });
    return completed;
  } catch (error) {
    await repositories.generations.finish(await processFailedJob(claimedJob), null);
    throw error;
  }
};

const startWorker = async () => {
  const sqlite = new Database(process.env.OBSIDIAN_RADIO_DB_PATH ?? defaultDbPath);
  const repositories = createRepositories(createDatabaseClient(sqlite));
  const ownerId = process.env.OBSIDIAN_RADIO_OWNER_ID ?? "default-user";
  const pollIntervalMs = Number(process.env.WORKER_POLL_INTERVAL_MS ?? "1000");
  // Legacy corruption checks are heuristic. Never delete user data on startup.

  if (resolveTtsProvider() === "deepseek") {
    if (!process.env.DEEPSEEK_API_KEY?.trim()) {
      console.error(
        "[worker] TTS_PROVIDER=deepseek 但 DEEPSEEK_API_KEY 未配置；生成任务会以「缺少 key」失败，请在 src/.env 填写后重启 worker"
      );
    }

    try {
      assertFfmpegAvailable(process.env.FFMPEG_BIN?.trim() || "ffmpeg");
      console.log("[worker] TTS_PROVIDER=deepseek：ffmpeg 自检通过");
    } catch (error) {
      console.error(
        `[worker] ${error instanceof Error ? error.message : String(error)}；当前配置下所有生成任务都会失败`
      );
    }
  }

  let tickInProgress = false;
  const tick = async () => {
    if (tickInProgress) {
      return;
    }

    tickInProgress = true;

    try {
      const completed = await runGenerationCycle(repositories, ownerId);

      if (completed) {
        console.log(`[worker] completed job ${completed.id}`);
      }
    } catch (error) {
      console.error("[worker] generation cycle failed", error);
    } finally {
      tickInProgress = false;
    }
  };

  await tick();
  const intervalId = setInterval(() => {
    void tick();
  }, pollIntervalMs);

  const shutdown = () => {
    clearInterval(intervalId);
    sqlite.close();
  };

  process.on("SIGINT", () => {
    shutdown();
    process.exit(0);
  });

  process.on("SIGTERM", () => {
    shutdown();
    process.exit(0);
  });
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void startWorker();
}
