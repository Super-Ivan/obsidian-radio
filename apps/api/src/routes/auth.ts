import type { FastifyInstance } from "fastify";

import { createSessionCookie, hasValidSession } from "../auth";
import type { AppContext } from "../app";

type LoginPayload = {
  password?: string;
};

export const registerAuthRoutes = async (app: FastifyInstance, context: AppContext) => {
  app.post("/auth/login", async (request, reply) => {
    const { password } = (request.body ?? {}) as LoginPayload;

    if (!password || password !== context.auth.password) {
      return reply.code(401).send({ message: "密码错误" });
    }

    reply.header("set-cookie", createSessionCookie(context.auth));
    return reply.code(204).send();
  });

  // P0 契约：前端首屏用一次请求判断登录态，避免每个页面各自 401 再弹登录。
  app.get("/auth/session", async (request, reply) => {
    if (!hasValidSession(request.headers.cookie, context.auth)) {
      return reply.code(401).send({ error: "unauthorized" });
    }

    return { authenticated: true };
  });
};
