import { randomUUID } from "node:crypto";
import { readFile, writeFile, rename, rm } from "node:fs/promises";
import { createReadStream, existsSync, statSync } from "node:fs";
import { join, resolve, sep } from "node:path";

import type { FastifyInstance } from "fastify";

import { auditionText } from "@obsidian-radio/core/src/audition";
import { isDirection, type Direction } from "@obsidian-radio/core/src/direction";
import { isFfmpegAvailable } from "@obsidian-radio/worker/src/tts/audio-post";
import { buildSynthesisSegments, createConfiguredSynthesizer } from "@obsidian-radio/worker/src/worker";
import { resolveTtsProvider } from "../runtime";
import type { AppContext } from "../app";
import { getChineseVoiceById } from "../voices";

type MediaParams = {
  filename: string;
};

type VoicePreviewPayload = {
  voiceId?: string;
  sample?: string;
  direction?: Direction;
  consent?: string;
};

export const registerMediaRoutes = async (app: FastifyInstance, context: AppContext) => {
  const pending = new Map<string, Promise<void>>();
  const previewText = "早上好，欢迎收听黑曜石电台。你有没有过这样的经历？走了无数次的路，今天，忽然听见了鸟叫。停一下，听听看。原来，生活里最动人的细节，一直都在。好，戴上耳机，咱们出发！";

  async function renderPreview(id: string, voice: string, destination: string, director: boolean, direction?:Direction) {
    const text = director ? auditionText : previewText;
    const programId = `${id}-${randomUUID()}`;
    const temporary = join(context.storageRoot, "audio", `${programId}.mp3`);
    try {
      const result = await createConfiguredSynthesizer({ storageRoot: context.storageRoot })({
        programId, voice, title: "试听", summary: text, direction,
        scriptText: text, segments: director && !direction ? buildSynthesisSegments(text) : [{ text }]
      });
      // Keep the verification result across cache hits and API restarts.
      // Publish the audio last, so it cannot be served before its notice.
      if (result.fallback) await writeFile(destination+".notice",result.fallback,"utf8");
      else await rm(destination+".notice",{force:true});
      await rename(temporary, destination);
    } finally {
      await rm(temporary, { force: true });
    }
  }

  app.post("/media/voice-preview", async (request, reply) => {
    const payload = (request.body ?? {}) as VoicePreviewPayload;
    const voice = payload.voiceId ? getChineseVoiceById(payload.voiceId) : null;

    if (!voice) {
      return reply.code(400).send({ message: "不支持的中文声音" });
    }

    const provider = resolveTtsProvider();
    const audition = payload.sample === "director";
    if ((payload.sample !== undefined && !audition) ||
        (payload.direction !== undefined && (!audition || !isDirection(payload.direction))))
      return reply.code(400).send({ message:"试听预设无效。" });
    if (audition && payload.consent !== provider)
      return reply.code(403).send({ message:"语音服务已变更，请刷新后再确认试听。" });
    if (audition || provider === "deepseek") {
      const lite = audition && provider === "edge" && payload.direction && !isFfmpegAvailable(process.env.FFMPEG_BIN?.trim() || "ffmpeg");
      const id = audition ? `preview-director-v3-${provider}-${voice.id}-${payload.direction ?? "plain"}${lite ? "-lite" : ""}` : `preview-radio-v2-${voice.id}`;
      const path = join(context.storageRoot, "audio", `${id}.mp3`);
      if (!existsSync(path)) {
        if (provider === "deepseek" && !process.env.DEEPSEEK_API_KEY?.trim()) {
          return reply.code(503).send({ message: "尚未配置 DeepSeek 密钥。" });
        }
        const task = pending.get(id) ?? renderPreview(id, voice.id, path, audition, payload.direction)
          .finally(() => pending.delete(id));
        pending.set(id, task);
        try {
          await task;
        } catch {
          return reply.code(502).send({ message: "试听合成失败，请检查语音服务与音频编码环境。未加入制作队列。" });
        }
      }
      const fallback = await readFile(path+".notice","utf8").catch((error: NodeJS.ErrnoException) =>
        error.code==="ENOENT" ? (lite ? "缺少 FFmpeg，仅应用读音与原生节奏。" : "") : "无法读取响度核验结果，请试听确认。");
      return { audioUrl: `/media/audio/${id}.mp3`, ...(fallback ? {fallback} : {}) };
    }

    const filename = `preview-${voice.id}.mp3`;
    const outputPath = join(context.storageRoot, "audio", filename);

    await context.synthesizeVoicePreview({
      outputPath,
      text: "这是 Obsidian Radio 当前所选中文播报声音的试听样例。",
      voiceId: voice.id
    });

    return {
      audioUrl: `/media/audio/${filename}`
    };
  });

  app.get<{ Params: MediaParams }>("/media/audio/:filename", async (request, reply) => {
    const audioRoot = resolve(context.storageRoot, "audio");
    const filePath = resolve(audioRoot, request.params.filename);
    const insideAudioRoot =
      filePath === audioRoot || filePath.startsWith(`${audioRoot}${sep}`);

    if (!insideAudioRoot || !existsSync(filePath)) {
      return reply.code(404).send({ message: "Not found" });
    }

    const fileSize = statSync(filePath).size;
    const rangeHeader = request.headers.range;

    reply.header("Cache-Control", "no-store");
    reply.header("Accept-Ranges", "bytes");


    if (typeof rangeHeader === "string") {
      const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());

      if (!match || (!match[1] && !match[2])) {
        return reply.code(416).send({ message: "Invalid range" });
      }

      const suffix = !match[1];
      const start = suffix ? Math.max(0,fileSize - Number(match[2])) : Number(match[1]);
      const end = suffix || !match[2] ? fileSize - 1 : Number(match[2]);

      if (
        !Number.isFinite(start) ||
        !Number.isFinite(end) ||
        start < 0 ||
        end < start ||
        start >= fileSize
      ) {
        reply.header("Content-Range", `bytes */${fileSize}`);
        return reply.code(416).send({ message: "Requested range not satisfiable" });
      }

      const safeEnd = Math.min(end, fileSize - 1);
      const chunkSize = safeEnd - start + 1;

      reply.type("audio/mpeg").code(206);
      reply.header("Content-Length", String(chunkSize));
      reply.header("Content-Range", `bytes ${start}-${safeEnd}/${fileSize}`);
      return reply.send(createReadStream(filePath, { start, end: safeEnd }));
    }

    reply.type("audio/mpeg");
    reply.header("Content-Length", String(fileSize));
    return reply.send(createReadStream(filePath));
  });
};
