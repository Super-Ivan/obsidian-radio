import { accessSync, constants } from "node:fs";

import type { FastifyInstance } from "fastify";

import type { AppContext } from "../app";
import { resolveBuildSha, resolveTtsProvider } from "../runtime";

const isStorageWritable = (storageRoot: string) => {
  try {
    accessSync(storageRoot, constants.W_OK);
    return true;
  } catch {
    return false;
  }
};

/**
 * 免鉴权探活接口：只暴露状态位，不暴露节目、笔记或凭据。
 * 契约：200 {"status":"ok","db":true,"queue":{...},"storage":true,"sha":"...","ttsProvider":"..."}
 */
export const registerHealthRoutes = async (app: FastifyInstance, context: AppContext) => {
  app.get("/health", async (_request, reply) => {
    let db = false;
    let queue = { queued: 0, running: 0 };

    try {
      db = await context.repositories.ping();
      const counts = await context.repositories.jobs.statusCounts(context.ownerId);
      queue = { queued: counts.queued, running: counts.running };
    } catch {
      // 探活失败只降级状态位，错误细节走日志，不回给匿名调用方。
      db = false;
    }

    const storage = isStorageWritable(context.storageRoot);
    const status = db && storage ? "ok" : "degraded";

    return reply.code(status === "ok" ? 200 : 503).send({
      status,
      db,
      queue,
      storage,
      sha: resolveBuildSha(),
      ttsProvider: resolveTtsProvider()
    });
  });
};
