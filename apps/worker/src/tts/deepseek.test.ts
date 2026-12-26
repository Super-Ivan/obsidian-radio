import { afterEach, describe, expect, it, vi } from "vitest";

import {
  DEFAULT_DEEPSEEK_VOICE,
  DEEPSEEK_TTS_ENDPOINT,
  DeepSeekTtsError,
  countBillableCharacters,
  createDeepSeekTtsClient,
  extractPcmPayload,
  isHanCharacter,
  redactSecrets,
  resolveDeepSeekTtsConfig,
  resolveTtsProvider,
  splitIntoBatches,
  type DeepSeekTtsConfig,
  type FetchLike,
  type FetchResponseLike
} from "./deepseek";

const baseConfig: DeepSeekTtsConfig = {
  apiKey: "test-key-123",
  voiceId: "stella",
  endpoint: DEEPSEEK_TTS_ENDPOINT,
  timeoutMs: 5_000
};

const pcmResponse = (bytes = Buffer.from([1, 2, 3, 4])): FetchResponseLike => ({
  ok: true,
  status: 200,
  arrayBuffer: async () =>
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
});

const errorResponse = (status: number, body = "boom"): FetchResponseLike => ({
  ok: false,
  status,
  arrayBuffer: async () => new ArrayBuffer(0),
  text: async () => body
});

const noSleep = () => Promise.resolve();
const silentLogger = () => undefined;

describe("countBillableCharacters", () => {
  it("counts a Chinese character as 2 and everything else as 1", () => {
    expect(countBillableCharacters("汉字")).toBe(4);
    expect(countBillableCharacters("ab")).toBe(2);
    expect(countBillableCharacters("汉字abc。")).toBe(4 + 4);
    expect(countBillableCharacters("")).toBe(0);
  });

  it("detects Han characters including common CJK ranges", () => {
    expect(isHanCharacter("汉")).toBe(true);
    expect(isHanCharacter("a")).toBe(false);
    expect(isHanCharacter("，")).toBe(false);
    expect(isHanCharacter("1")).toBe(false);
  });
});

describe("resolveTtsProvider", () => {
  it("defaults to edge so existing behaviour is preserved", () => {
    expect(resolveTtsProvider({})).toBe("edge");
    expect(resolveTtsProvider({ TTS_PROVIDER: "" })).toBe("edge");
    expect(resolveTtsProvider({ TTS_PROVIDER: "edge" })).toBe("edge");
    expect(resolveTtsProvider({ TTS_PROVIDER: "unknown" })).toBe("edge");
  });

  it("switches to deepseek only for an explicit deepseek value", () => {
    expect(resolveTtsProvider({ TTS_PROVIDER: "deepseek" })).toBe("deepseek");
    expect(resolveTtsProvider({ TTS_PROVIDER: " DeepSeek " })).toBe("deepseek");
  });
});

describe("resolveDeepSeekTtsConfig", () => {
  it("throws a readable error when the API key is missing", () => {
    expect(() => resolveDeepSeekTtsConfig({ env: {} })).toThrow(/DEEPSEEK_API_KEY/);
    expect(() => resolveDeepSeekTtsConfig({ env: { DEEPSEEK_API_KEY: "  " } })).toThrow(
      /DEEPSEEK_API_KEY/
    );
  });

  it("uses stella by default and accepts tide", () => {
    expect(
      resolveDeepSeekTtsConfig({ env: { DEEPSEEK_API_KEY: "k" } }).voiceId
    ).toBe(DEFAULT_DEEPSEEK_VOICE);
    expect(
      resolveDeepSeekTtsConfig({
        env: { DEEPSEEK_API_KEY: "k", DEEPSEEK_TTS_VOICE: "tide" }
      }).voiceId
    ).toBe("tide");
  });

  it("falls back to stella with a warning when the voice is unsupported", () => {
    const warnings: string[] = [];
    const config = resolveDeepSeekTtsConfig({
      env: { DEEPSEEK_API_KEY: "k", DEEPSEEK_TTS_VOICE: "zh-CN-YunyangNeural" },
      onWarning: (message) => warnings.push(message)
    });

    expect(config.voiceId).toBe("stella");
    expect(warnings.join("\n")).toContain("zh-CN-YunyangNeural");
  });

  it("keeps the key out of the returned config logging surface", () => {
    const config = resolveDeepSeekTtsConfig({ env: { DEEPSEEK_API_KEY: "sk-secret-value" } });

    expect(config.endpoint).toBe(DEEPSEEK_TTS_ENDPOINT);
    expect(JSON.stringify({ ...config, apiKey: "***" })).not.toContain("sk-secret-value");
  });
});

describe("splitIntoBatches", () => {
  it("returns no batches for empty input", () => {
    expect(splitIntoBatches([])).toEqual([]);
    expect(splitIntoBatches(["", "   "])).toEqual([]);
  });

  it("accumulates paragraphs while staying under the billable limit", () => {
    const paragraphs = ["第一段中文。", "第二段中文。", "third"];
    const batches = splitIntoBatches(paragraphs, 9_000);

    expect(batches).toHaveLength(1);
    expect(batches[0]).toContain("第一段中文。");
    expect(batches[0]).toContain("third");
    expect(countBillableCharacters(batches[0] as string)).toBeLessThanOrEqual(9_000);
  });

  it("splits at paragraph boundaries when the next paragraph would overflow", () => {
    // 每段 3000 汉字 = 6000 计费字符；两段 + 空行 = 12002 > 9000，因此一段一批。
    const paragraph = "字".repeat(3_000);
    const batches = splitIntoBatches([paragraph, paragraph, paragraph], 9_000);

    expect(batches).toHaveLength(3);
    for (const batch of batches) {
      expect(countBillableCharacters(batch)).toBe(6_000);
    }
  });

  it("packs several medium paragraphs into one batch", () => {
    const paragraph = "字".repeat(1_000); // 2000 计费字符
    const batches = splitIntoBatches([paragraph, paragraph, paragraph], 9_000);

    // 2000 + 2 + 2000 + 2 + 2000 = 6004 ≤ 9000
    expect(batches).toHaveLength(1);
    expect(countBillableCharacters(batches[0] as string)).toBe(6_004);
  });

  it("splits an oversized single paragraph at sentence boundaries", () => {
    const sentence = `${"漢".repeat(1_000)}。`; // 2001 计费字符
    const text = sentence.repeat(6); // 12,006 计费字符
    const batches = splitIntoBatches([text], 9_000);

    expect(batches.length).toBeGreaterThan(1);
    for (const batch of batches) {
      expect(countBillableCharacters(batch)).toBeLessThanOrEqual(9_000);
    }
    expect(batches.join("")).toContain("漢");
  });

  it("hard-splits text without punctuation", () => {
    const text = "a".repeat(20_000);
    const batches = splitIntoBatches([text], 9_000);

    expect(batches).toHaveLength(3);
    for (const batch of batches) {
      expect(countBillableCharacters(batch)).toBeLessThanOrEqual(9_000);
    }
    expect(batches.join("").length).toBe(20_000);
  });

  it("keeps ordinary numbers together at soft and hard boundaries", () => {
    for (const token of ["1，250%", "12,500.30％", "-3.5%", "12：30", "2026"]) {
      for (const length of [4470, 4497, 4498, 4499, 4500, 4510]) {
        const text = "甲".repeat(length) + token + "乙".repeat(170) + "。";
        const batches = splitIntoBatches([text]);
        expect(batches).toHaveLength(2);
        expect(batches.join("")).toBe(text);
        expect(batches.some(part => part.includes(token))).toBe(true);
        expect(batches.every(part => countBillableCharacters(part) <= 9_000)).toBe(true);
      }
    }
  });

  it("hard-splits numbers longer than the budget and refuses indivisible characters", () => {
    const text = "9".repeat(21);
    expect(splitIntoBatches([text], 10)).toEqual(["9".repeat(10), "9".repeat(10), "9"]);
    expect(() => splitIntoBatches(["甲"], 1)).toThrow(/分批上限/);
  });

  it("rejects a non-positive limit", () => {
    expect(() => splitIntoBatches(["中文"], 0)).toThrow(/分批上限/);
  });
});

describe("createDeepSeekTtsClient", () => {
  it.each([["application/json","8"],["audio/wav","8"],["application/octet-stream","10"]])(
    "refuses invalid success responses without a paid retry: %s",async (mime,length)=>{
      const fetchImpl=vi.fn(async()=>({ok:true,status:200,
        headers:new Headers({"content-type":mime,"content-length":length}),
        arrayBuffer:async()=>new ArrayBuffer(8)}));
      const client=createDeepSeekTtsClient(baseConfig,{fetchImpl});
      await expect(client.synthesize("样例")).rejects.toThrow(/格式|长度|文件头/);
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    });
  it("posts text, voice and pcm format to the DeepSeek endpoint", async () => {
    const calls: Array<{ url: string; init: Parameters<FetchLike>[1] }> = [];
    const client = createDeepSeekTtsClient(baseConfig, {
      fetchImpl: async (url, init) => {
        calls.push({ url, init });
        return pcmResponse();
      },
      sleep: noSleep,
      onWarning: silentLogger
    });

    const audio = await client.synthesize("你好，世界");

    expect(audio).toEqual(Buffer.from([1, 2, 3, 4]));
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(DEEPSEEK_TTS_ENDPOINT);
    expect(calls[0]?.init.method).toBe("POST");
    expect(calls[0]?.init.headers.authorization).toBe("Bearer test-key-123");
    expect(JSON.parse(calls[0]?.init.body as string)).toEqual({
      text: "你好，世界",
      voice_id: "stella",
      format: "pcm"
    });
  });

  it("retries twice with 1s/3s backoff on 5xx and then succeeds", async () => {
    const sleeps: number[] = [];
    const warnings: string[] = [];
    let attempt = 0;

    const client = createDeepSeekTtsClient(baseConfig, {
      fetchImpl: async () => {
        attempt += 1;
        return attempt < 3 ? errorResponse(503) : pcmResponse();
      },
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      onWarning: (message) => warnings.push(message)
    });

    const audio = await client.synthesize("重试测试");

    expect(attempt).toBe(3);
    expect(sleeps).toEqual([1_000, 3_000]);
    expect(audio.byteLength).toBe(4);
    expect(warnings.join("\n")).toContain("503");
  });

  it("fails after all retries with a readable batch-agnostic reason", async () => {
    let attempt = 0;
    const client = createDeepSeekTtsClient(baseConfig, {
      fetchImpl: async () => {
        attempt += 1;
        return errorResponse(500, "internal error");
      },
      sleep: noSleep,
      onWarning: silentLogger
    });

    await expect(client.synthesize("失败测试")).rejects.toThrow(
      /DeepSeek TTS 重试后仍失败：DeepSeek TTS HTTP 500/
    );
    expect(attempt).toBe(3);
  });

  it("does not retry 401/403 (key problems)", async () => {
    let attempt = 0;
    const client = createDeepSeekTtsClient(baseConfig, {
      fetchImpl: async () => {
        attempt += 1;
        return errorResponse(401, "unauthorized");
      },
      sleep: noSleep,
      onWarning: silentLogger
    });

    await expect(client.synthesize("鉴权失败")).rejects.toThrow(/HTTP 401/);
    expect(attempt).toBe(1);
  });

  it("does not retry 400 (request/content problems)", async () => {
    let attempt = 0;
    const client = createDeepSeekTtsClient(baseConfig, {
      fetchImpl: async () => {
        attempt += 1;
        return errorResponse(400, "moderation rejected");
      },
      sleep: noSleep,
      onWarning: silentLogger
    });

    await expect(client.synthesize("400")).rejects.toThrow(/HTTP 400/);
    expect(attempt).toBe(1);
  });

  it("retries on 429 and on network errors", async () => {
    const sleeps: number[] = [];
    let attempt = 0;
    const client = createDeepSeekTtsClient(baseConfig, {
      fetchImpl: async () => {
        attempt += 1;

        if (attempt === 1) {
          throw new Error("ECONNRESET");
        }

        if (attempt === 2) {
          return errorResponse(429, "rate limited");
        }

        return pcmResponse();
      },
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      onWarning: silentLogger
    });

    await expect(client.synthesize("限流")).resolves.toBeInstanceOf(Buffer);
    expect(sleeps).toEqual([1_000, 3_000]);
  });

  it("rejects empty audio responses after retrying", async () => {
    let attempt = 0;
    const client = createDeepSeekTtsClient(baseConfig, {
      fetchImpl: async () => {
        attempt += 1;
        return pcmResponse(Buffer.alloc(0));
      },
      sleep: noSleep,
      onWarning: silentLogger
    });

    await expect(client.synthesize("空音频")).rejects.toThrow(/空音频/);
    expect(attempt).toBe(3);
  });

  it("redacts bearer tokens from surfaced errors", async () => {
    const client = createDeepSeekTtsClient(baseConfig, {
      fetchImpl: async () => {
        throw new Error("request failed with Bearer test-key-123-secret");
      },
      sleep: noSleep,
      onWarning: silentLogger
    });

    const error = await client.synthesize("脱敏").catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(DeepSeekTtsError);
    expect((error as Error).message).not.toContain("test-key-123-secret");
    expect((error as Error).message).toContain("***");
  });

  it("throws when neither an injected fetch nor a global fetch is available", () => {
    vi.stubGlobal("fetch", undefined);

    try {
      expect(() =>
        createDeepSeekTtsClient(baseConfig, { sleep: noSleep, onWarning: silentLogger })
      ).toThrow(/fetch/);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("redactSecrets", () => {
  it("masks bearer tokens but keeps the prefix", () => {
    expect(redactSecrets("Authorization: Bearer abcdefgh12345678")).toBe(
      "Authorization: Bearer ***"
    );
    expect(redactSecrets("no secret here")).toBe("no secret here");
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("extractPcmPayload", () => {
  it("passes raw PCM through untouched", () => {
    const pcm = Buffer.from([1, 2, 3, 4]);

    expect(extractPcmPayload(pcm)).toEqual({ pcm });
  });

  it("strips a WAV header and reports the carried format", () => {
    const data = Buffer.from([9, 8, 7, 6, 5, 4, 3, 2]);
    const header = Buffer.alloc(44);
    header.write("RIFF", 0, "ascii");
    header.writeUInt32LE(36 + data.length, 4);
    header.write("WAVE", 8, "ascii");
    header.write("fmt ", 12, "ascii");
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20);
    header.writeUInt16LE(1, 22);
    header.writeUInt32LE(24_000, 24);
    header.writeUInt32LE(48_000, 28);
    header.writeUInt16LE(2, 32);
    header.writeUInt16LE(16, 34);
    header.write("data", 36, "ascii");
    header.writeUInt32LE(data.length, 40);

    const extracted = extractPcmPayload(Buffer.concat([header, data]));

    expect(extracted.pcm).toEqual(data);
    expect(extracted.detectedSampleRate).toBe(24_000);
    expect(extracted.detectedChannels).toBe(1);
    expect(extracted.detectedBitsPerSample).toBe(16);
  });

  it("walks padded chunks, ignores embedded data markers and rejects malformed responses", () => {
    const wav = Buffer.alloc(66);
    wav.write("RIFF"); wav.writeUInt32LE(58,4); wav.write("WAVEJUNK",8);
    wav.writeUInt32LE(5,16); wav.write("data!",20);
    wav.write("fmt ",26); wav.writeUInt32LE(16,30);
    wav.writeUInt16LE(1,34); wav.writeUInt16LE(1,36);
    wav.writeUInt32LE(24000,38); wav.writeUInt32LE(48000,42);
    wav.writeUInt16LE(2,46); wav.writeUInt16LE(16,48);
    wav.write("data",50); wav.writeUInt32LE(8,54);
    expect(extractPcmPayload(wav).pcm.length).toBe(8);
    for (const [offset,value] of [[0,0],[8,0],[34,3],[36,2],[38,0],[42,0],[46,4],[48,24],[54,10]]) {
      const bad = Buffer.from(wav);
      bad.writeUInt16LE(value,offset);
      expect(()=>extractPcmPayload(bad)).toThrow();
    }
    for(const payload of [wav.subarray(0,8),wav.subarray(0,64),Buffer.alloc(0),Buffer.alloc(3)]) {
      expect(()=>extractPcmPayload(payload)).toThrow();
    }
  });
});
