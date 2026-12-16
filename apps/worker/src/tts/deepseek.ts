/**
 * DeepSeek 官方 TTS 客户端（P0 A 线）。
 *
 * API 事实（contract 2.2）：
 * - POST https://api.deepseek.com/v1/tools/tts
 * - body: { text, voice_id, format: "pcm" }
 * - 返回 24 kHz / 16-bit / 单声道 原始 PCM
 * - 单请求 ≤ 10,000 计费字符（汉字 = 2，其他 = 1）；我们按 ≤ 9,000 分批留余量
 * - 只有两个音色：stella（女）/ tide（男）
 *
 * 本模块只负责「文本 → 分批 → PCM」，不做文件落盘/编码（见 audio-post.ts）。
 * 所有网络出口都走注入的 fetchImpl，单测零真实网络。
 */

export const DEEPSEEK_TTS_ENDPOINT = "https://api.deepseek.com/v1/tools/tts";
export const DEFAULT_DEEPSEEK_VOICE = "stella";
export const SUPPORTED_DEEPSEEK_VOICES = ["stella", "tide"] as const;
export const MAX_BILLABLE_CHARACTERS_PER_REQUEST = 10_000;
export const DEFAULT_MAX_BILLABLE_CHARACTERS_PER_BATCH = 9_000;
export const DEFAULT_BATCH_SILENCE_MS = 800;
export const DEFAULT_TIMEOUT_MS = 120_000;

export type DeepSeekVoiceId = (typeof SUPPORTED_DEEPSEEK_VOICES)[number];

export type TtsProviderId = "deepseek" | "edge";

/** 只有显式 `TTS_PROVIDER=deepseek` 才切到 DeepSeek，其余（含缺省）保持 edge 现状。 */
export const resolveTtsProvider = (env: NodeJS.ProcessEnv = process.env): TtsProviderId =>
  env.TTS_PROVIDER?.trim().toLowerCase() === "deepseek" ? "deepseek" : "edge";

export type DeepSeekTtsConfig = {
  apiKey: string;
  voiceId: DeepSeekVoiceId;
  endpoint: string;
  timeoutMs: number;
};

const HAN_CHARACTER_PATTERN = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3007]/u;

export const isHanCharacter = (character: string): boolean =>
  HAN_CHARACTER_PATTERN.test(character);

/** 汉字 = 2，其余（含标点、空白、拉丁字母、数字）= 1。 */
export const countBillableCharacters = (text: string): number => {
  let total = 0;

  for (const character of text) {
    total += isHanCharacter(character) ? 2 : 1;
  }

  return total;
};

const terminalPunctuationPattern = /(?<=[。！？!?；;，,、：:\n])/u;

/**
 * 把单个超长段落切成计费字符 ≤ maxBillable 的片段。
 * 先按标点断（保留标点），仍超长再按字符硬切（不切断计费单位）。
 */
const splitOversizedParagraph = (text: string, maxBillable: number): string[] => {
  const sentences = text
    .split(terminalPunctuationPattern)
    .map((part) => part.trim())
    .filter(Boolean);

  const pieces: string[] = [];

  for (const sentence of sentences.length > 0 ? sentences : [text.trim()]) {
    if (countBillableCharacters(sentence) <= maxBillable) {
      pieces.push(sentence);
      continue;
    }

    // 逐字符累加计费单位（不要每轮重算整串，否则长段落是 O(n^2)）。
    let current = "";
    let currentUnits = 0;

    for (const character of sentence) {
      const units = isHanCharacter(character) ? 2 : 1;

      if (current && currentUnits + units > maxBillable) {
        pieces.push(current.trim());
        current = character;
        currentUnits = units;
        continue;
      }

      current += character;
      currentUnits += units;
    }

    if (current.trim()) {
      pieces.push(current.trim());
    }
  }

  return pieces.filter(Boolean);
};

/**
 * 按段落累积成批：每批计费字符 ≤ maxBillable，段间用空行连接（TTS 会在空行处自然停顿）。
 * 段落边界优先于字符数，避免把一句话切成两批。
 */
export const splitIntoBatches = (
  paragraphs: readonly string[],
  maxBillable: number = DEFAULT_MAX_BILLABLE_CHARACTERS_PER_BATCH
): string[] => {
  if (!Number.isFinite(maxBillable) || maxBillable <= 0) {
    throw new Error(`分批上限必须是正数，收到 ${maxBillable}`);
  }

  const pieces: Array<{ text: string; units: number }> = [];

  for (const paragraph of paragraphs) {
    const normalized = paragraph.trim();

    if (!normalized) {
      continue;
    }

    const paragraphUnits = countBillableCharacters(normalized);

    if (paragraphUnits <= maxBillable) {
      pieces.push({ text: normalized, units: paragraphUnits });
      continue;
    }

    for (const piece of splitOversizedParagraph(normalized, maxBillable)) {
      pieces.push({ text: piece, units: countBillableCharacters(piece) });
    }
  }

  const separatorUnits = countBillableCharacters("\n\n");
  const batches: string[] = [];
  let current = "";
  let currentUnits = 0;

  for (const piece of pieces) {
    if (!current) {
      current = piece.text;
      currentUnits = piece.units;
      continue;
    }

    if (currentUnits + separatorUnits + piece.units <= maxBillable) {
      current = `${current}\n\n${piece.text}`;
      currentUnits += separatorUnits + piece.units;
      continue;
    }

    batches.push(current);
    current = piece.text;
    currentUnits = piece.units;
  }

  if (current) {
    batches.push(current);
  }

  return batches;
};

export type DeepSeekTtsConfigOptions = {
  env?: NodeJS.ProcessEnv;
  onWarning?: (message: string) => void;
};

/**
 * 只读 env，不打印、不落库、不回传前端。
 * 缺 key 时抛可读错误；音色非法时回退缺省并告警（避免生产静默失败在周一早上）。
 */
export const resolveDeepSeekTtsConfig = ({
  env = process.env,
  onWarning = (message) => console.warn(message)
}: DeepSeekTtsConfigOptions = {}): DeepSeekTtsConfig => {
  const apiKey = env.DEEPSEEK_API_KEY?.trim();

  if (!apiKey) {
    throw new Error(
      "TTS_PROVIDER=deepseek 但环境变量 DEEPSEEK_API_KEY 未配置（在 NAS 的 src/.env 里填 key 后重启 worker）"
    );
  }

  const rawVoiceValue = env.DEEPSEEK_TTS_VOICE?.trim() ?? "";
  const rawVoice = rawVoiceValue.toLowerCase();
  let voiceId: DeepSeekVoiceId = DEFAULT_DEEPSEEK_VOICE;

  if (rawVoice) {
    if ((SUPPORTED_DEEPSEEK_VOICES as readonly string[]).includes(rawVoice)) {
      voiceId = rawVoice as DeepSeekVoiceId;
    } else {
      onWarning(
        `DEEPSEEK_TTS_VOICE=${rawVoiceValue} 不是受支持音色，已回退 ${DEFAULT_DEEPSEEK_VOICE}（可选 stella|tide）`
      );
    }
  }

  const configuredTimeout = Number(env.DEEPSEEK_TTS_TIMEOUT_MS ?? DEFAULT_TIMEOUT_MS);
  const timeoutMs =
    Number.isFinite(configuredTimeout) && configuredTimeout > 0
      ? configuredTimeout
      : DEFAULT_TIMEOUT_MS;

  return {
    apiKey,
    voiceId,
    endpoint: env.DEEPSEEK_TTS_ENDPOINT?.trim() || DEEPSEEK_TTS_ENDPOINT,
    timeoutMs
  };
};

export type PcmPayload = {
  pcm: Buffer;
  /** 若响应带 WAV 头则记录头里的采样率，便于日志核对（约定应为 24000）。 */
  detectedSampleRate?: number;
  detectedChannels?: number;
  detectedBitsPerSample?: number;
};

/**
 * 约定返回裸 PCM（24 kHz/16bit/单声道）。真实接口若带 44 字节 WAV 头，
 * 这里剥掉，避免把 "RIFF" 当采样数据送进 ffmpeg（会变成噪声/爆音）。
 */
export const extractPcmPayload = (payload: Buffer): PcmPayload => {
  const isRiff =
    payload.length >= 44 &&
    payload.subarray(0, 4).toString("ascii") === "RIFF" &&
    payload.subarray(8, 12).toString("ascii") === "WAVE";

  if (!isRiff) {
    return { pcm: payload };
  }

  const detectedChannels = payload.readUInt16LE(22);
  const detectedSampleRate = payload.readUInt32LE(24);
  const detectedBitsPerSample = payload.readUInt16LE(34);
  const dataOffset = payload.indexOf("data", 12, "ascii");

  if (dataOffset < 0 || dataOffset + 8 > payload.length) {
    return { pcm: payload, detectedSampleRate, detectedChannels, detectedBitsPerSample };
  }

  const dataLength = payload.readUInt32LE(dataOffset + 4);

  return {
    pcm: payload.subarray(dataOffset + 8, dataOffset + 8 + dataLength),
    detectedSampleRate,
    detectedChannels,
    detectedBitsPerSample
  };
};

export type FetchResponseLike = {
  ok: boolean;
  status: number;
  arrayBuffer: () => Promise<ArrayBuffer>;
  text?: () => Promise<string>;
};

export type FetchLike = (
  input: string,
  init: {
    method: string;
    headers: Record<string, string>;
    body: string;
    signal?: AbortSignal;
  }
) => Promise<FetchResponseLike>;

export class DeepSeekTtsError extends Error {
  readonly status?: number;
  readonly retryable: boolean;

  constructor(message: string, options: { status?: number; retryable: boolean; cause?: unknown } = { retryable: true }) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "DeepSeekTtsError";
    this.status = options.status;
    this.retryable = options.retryable;
  }
}

/** 401/403 = key 问题，重试无意义；429/5xx/网络 = 重试；400 = 内容/请求问题，直接失败。 */
const isRetryableStatus = (status: number): boolean =>
  status === 429 || status >= 500;

const REDACT_PATTERN = /(Bearer\s+)([A-Za-z0-9._~+/-]{8,})/g;

export const redactSecrets = (message: string): string => message.replace(REDACT_PATTERN, "$1***");

const describeHttpFailure = async (
  response: FetchResponseLike
): Promise<string> => {
  let detail = "";

  try {
    const body = await response.text?.();
    detail = body ? `: ${body.slice(0, 200).replace(/\s+/g, " ").trim()}` : "";
  } catch {
    detail = "";
  }

  return `HTTP ${response.status}${detail}`;
};

export type DeepSeekTtsClientOptions = {
  fetchImpl?: FetchLike;
  sleep?: (milliseconds: number) => Promise<void>;
  maxRetries?: number;
  backoffMs?: readonly number[];
  onWarning?: (message: string) => void;
};

export type DeepSeekTtsClient = {
  config: DeepSeekTtsConfig;
  synthesize: (text: string) => Promise<Buffer>;
};

const defaultSleep = (milliseconds: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, milliseconds);
  });

export const createDeepSeekTtsClient = (
  config: DeepSeekTtsConfig,
  {
    fetchImpl = globalThis.fetch as unknown as FetchLike | undefined,
    sleep = defaultSleep,
    maxRetries = 2,
    backoffMs = [1_000, 3_000],
    onWarning = (message) => console.warn(message)
  }: DeepSeekTtsClientOptions = {}
): DeepSeekTtsClient => {
  if (!fetchImpl) {
    throw new Error("当前 Node 运行时没有全局 fetch，请显式注入 fetchImpl");
  }

  const synthesize = async (text: string): Promise<Buffer> => {
    const payload = JSON.stringify({ text, voice_id: config.voiceId, format: "pcm" });
    const attempts = maxRetries + 1;
    let lastError: unknown;

    for (let attempt = 0; attempt < attempts; attempt += 1) {
      const controller = new AbortController();
      const timeoutHandle = setTimeout(() => controller.abort(), config.timeoutMs);

      try {
        const response = await fetchImpl(config.endpoint, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${config.apiKey}`
          },
          body: payload,
          signal: controller.signal
        });

        if (!response.ok) {
          const retryable = isRetryableStatus(response.status);

          throw new DeepSeekTtsError(
            `DeepSeek TTS ${await describeHttpFailure(response)}`,
            { status: response.status, retryable }
          );
        }

        const audio = Buffer.from(await response.arrayBuffer());

        if (audio.byteLength === 0) {
          throw new DeepSeekTtsError("DeepSeek TTS 返回空音频", { retryable: true });
        }

        return audio;
      } catch (error) {
        lastError = error;

        const retryable =
          error instanceof DeepSeekTtsError ? error.retryable : true;

        if (!retryable || attempt >= attempts - 1) {
          break;
        }

        const delay = backoffMs[Math.min(attempt, backoffMs.length - 1)] ?? 0;
        onWarning(
          `DeepSeek TTS 第 ${attempt + 1}/${attempts} 次尝试失败（${redactSecrets((error as Error)?.message ?? String(error))}），${delay}ms 后重试`
        );
        await sleep(delay);
      } finally {
        clearTimeout(timeoutHandle);
      }
    }

    const message = redactSecrets(
      (lastError as Error)?.message ?? String(lastError)
    );
    throw new DeepSeekTtsError(`DeepSeek TTS 重试后仍失败：${message}`, { retryable: false, cause: lastError });
  };

  return { config, synthesize };
};
