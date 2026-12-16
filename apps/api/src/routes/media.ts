import { randomUUID } from "node:crypto";
import { rename, rm } from "node:fs/promises";
import { createReadStream, existsSync, statSync } from "node:fs";
import { join, resolve, sep } from "node:path";

import type { FastifyInstance } from "fastify";

import { createDeepSeekSynthesizer } from "@obsidian-radio/worker/src/worker";
import { resolveTtsProvider } from "../runtime";
import type { AppContext } from "../app";
import { getChineseVoiceById } from "../voices";

type MediaParams = {
  filename: string;
};

type VoicePreviewPayload = {
  voiceId?: string;
};

export const registerMediaRoutes = async (app: FastifyInstance, context: AppContext) => {
  const pending = new Map<string, Promise<void>>();
  const previewText = "早上好，欢迎收听黑曜石电台。你有没有过这样的经历？走了无数次的路，今天，忽然听见了鸟叫。停一下，听听看。原来，生活里最动人的细节，一直都在。好，戴上耳机，咱们出发！";

  async function renderPreview(id: string, voice: string, destination: string) {
    const programId = `${id}-${randomUUID()}`;
    const temporary = join(context.storageRoot, "audio", `${programId}.mp3`);
    try {
      await createDeepSeekSynthesizer({ storageRoot: context.storageRoot })({
        programId, voice, title: "试听", summary: previewText,
        scriptText: previewText, segments: [{ text: previewText }]
      });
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

    if (resolveTtsProvider() === "deepseek") {
      const id = `preview-radio-v1-${voice.id}`;
      const path = join(context.storageRoot, "audio", `${id}.mp3`);
      if (!existsSync(path)) {
        if (!process.env.DEEPSEEK_API_KEY?.trim()) {
          return reply.code(503).send({ message: "尚未配置 DeepSeek 密钥。" });
        }
        const task = pending.get(id) ?? renderPreview(id, voice.id, path)
          .finally(() => pending.delete(id));
        pending.set(id, task);
        try {
          await task;
        } catch {
          return reply.code(502).send({ message: "试听合成失败，请检查 DeepSeek 服务、余额和音频编码环境。" });
        }
      }
      return { audioUrl: `/media/audio/${id}.mp3` };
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
