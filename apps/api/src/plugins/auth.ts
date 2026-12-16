import type { FastifyInstance } from "fastify";

import { hasValidSession, type SessionConfig } from "../auth";

/**
 * P0 契约：除白名单外所有路由都必须带有效会话 cookie。
 * 白名单只有登录与健康检查；401 响应体固定为 {"error":"unauthorized"}，前端按此识别。
 */
const publicRoutes = new Set(["POST /auth/login", "GET /health", "HEAD /health"]);

const toRouteKey = (method: string, url: string) => {
  const path = url.split("?")[0] ?? url;
  return `${method.toUpperCase()} ${path}`;
};

export const registerAuthGuard = (app: FastifyInstance, auth: SessionConfig) => {
  app.addHook("onRequest", async (request, reply) => {
    if ((request.routeOptions.config as {deviceOnly?:boolean})?.deviceOnly === true) return;
    if (publicRoutes.has(toRouteKey(request.method, request.url))) {
      return;
    }

    if (!hasValidSession(request.headers.cookie, auth)) {
      return reply.code(401).send({ error: "unauthorized" });
    }
  });
};
