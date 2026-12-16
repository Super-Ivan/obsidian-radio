import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createInMemoryDb } from "@obsidian-radio/db/src/index";

import { buildApp, DEFAULT_BODY_LIMIT } from "./app";

const protectedRoutes = [
  { method: "GET", url: "/programs" },
  { method: "GET", url: "/programs/missing/transcript" },
  { method: "GET", url: "/programs/today" },
  { method: "GET", url: "/settings" },
  { method: "GET", url: "/media/audio/missing.mp3" },
  { method: "GET", url: "/v2/studio/latest" },
  { method: "PUT", url: "/settings" },
  { method: "POST", url: "/generate" },
  { method: "POST", url: "/uploads" },
  { method: "POST", url: "/media/voice-preview" },
  { method: "PATCH", url: "/programs/missing/archive" },
  { method: "PATCH", url: "/programs/missing/restore" },
  { method: "DELETE", url: "/programs/missing" },
  { method: "POST", url: "/v2/studio/from-text" }
] as const;

describe("auth guard matrix", () => {
  const appsToClose: Array<Awaited<ReturnType<typeof buildApp>>> = [];
  const dbsToClose: Array<ReturnType<typeof createInMemoryDb>> = [];
  const tempDirsToRemove: string[] = [];

  const buildTestApp = async (options: Parameters<typeof buildApp>[0] = {}) => {
    const db = createInMemoryDb();
    dbsToClose.push(db);
    const app = await buildApp({ db, ...options });
    appsToClose.push(app);

    return app;
  };

  const loginCookie = async (app: Awaited<ReturnType<typeof buildApp>>) => {
    const login = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { password: "change-me" }
    });

    expect(login.statusCode).toBe(204);

    return `session=${login.cookies[0]?.value}`;
  };

  beforeEach(() => {
    delete process.env.TTS_PROVIDER;
    delete process.env.GIT_SHA;
  });

  afterEach(async () => {
    while (appsToClose.length > 0) {
      await appsToClose.pop()?.close();
    }

    while (dbsToClose.length > 0) {
      dbsToClose.pop()?.close();
    }

    while (tempDirsToRemove.length > 0) {
      const dir = tempDirsToRemove.pop();

      if (dir) {
        rmSync(dir, { force: true, recursive: true });
      }
    }
  });

  it.each(protectedRoutes)(
    "rejects unauthenticated $method $url with the contract error body",
    async ({ method, url }) => {
      const app = await buildTestApp();
      const response = await app.inject({ method, url });

      expect(response.statusCode).toBe(401);
      expect(response.json()).toEqual({ error: "unauthorized" });
    }
  );

  it("keeps POST /auth/login public and issues a session cookie", async () => {
    const app = await buildTestApp();
    const badLogin = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { password: "wrong" }
    });
    const goodLogin = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { password: "change-me" }
    });

    expect(badLogin.statusCode).toBe(401);
    expect(goodLogin.statusCode).toBe(204);
    expect(goodLogin.headers["set-cookie"]).toContain("session=");
  });

  it("keeps GET /health public", async () => {
    const storageRoot = mkdtempSync(join(tmpdir(), "obsidian-radio-public-health-"));
    tempDirsToRemove.push(storageRoot);
    const app = await buildTestApp({ storageRoot });
    const response = await app.inject({ method: "GET", url: "/health" });

    expect(response.statusCode).toBe(200);
  });

  it("answers GET /auth/session for logged-in and anonymous callers", async () => {
    const app = await buildTestApp();

    const anonymous = await app.inject({ method: "GET", url: "/auth/session" });
    expect(anonymous.statusCode).toBe(401);
    expect(anonymous.json()).toEqual({ error: "unauthorized" });

    const cookie = await loginCookie(app);
    const authenticated = await app.inject({
      method: "GET",
      url: "/auth/session",
      headers: { cookie }
    });

    expect(authenticated.statusCode).toBe(200);
    expect(authenticated.json()).toEqual({ authenticated: true });
  });

  it("accepts the session cookie on protected read routes", async () => {
    const app = await buildTestApp();
    const cookie = await loginCookie(app);

    const programs = await app.inject({
      method: "GET",
      url: "/programs",
      headers: { cookie }
    });
    const settings = await app.inject({
      method: "GET",
      url: "/settings",
      headers: { cookie }
    });

    expect(programs.statusCode).toBe(200);
    expect(programs.json()).toEqual([]);
    expect(settings.statusCode).toBe(200);
  });
});

describe("health endpoint", () => {
  const appsToClose: Array<Awaited<ReturnType<typeof buildApp>>> = [];
  const dbsToClose: Array<ReturnType<typeof createInMemoryDb>> = [];
  const tempDirsToRemove: string[] = [];

  afterEach(async () => {
    while (appsToClose.length > 0) {
      await appsToClose.pop()?.close();
    }

    while (dbsToClose.length > 0) {
      dbsToClose.pop()?.close();
    }

    while (tempDirsToRemove.length > 0) {
      const dir = tempDirsToRemove.pop();

      if (dir) {
        rmSync(dir, { force: true, recursive: true });
      }
    }

    delete process.env.TTS_PROVIDER;
    delete process.env.GIT_SHA;
  });

  it("reports ok, db, queue, storage, sha and ttsProvider", async () => {
    const db = createInMemoryDb();
    dbsToClose.push(db);
    const storageRoot = mkdtempSync(join(tmpdir(), "obsidian-radio-health-"));
    tempDirsToRemove.push(storageRoot);
    process.env.GIT_SHA = "abc1234";

    const app = await buildApp({ db, storageRoot });
    appsToClose.push(app);

    const response = await app.inject({ method: "GET", url: "/health" });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      status: "ok",
      db: true,
      queue: { queued: 0, running: 0 },
      storage: true,
      sha: "abc1234",
      ttsProvider: "edge"
    });
  });

  it("degrades to 503 when the storage root is missing", async () => {
    const db = createInMemoryDb();
    dbsToClose.push(db);
    const app = await buildApp({ db, storageRoot: join(tmpdir(), "obsidian-radio-missing-storage") });
    appsToClose.push(app);

    const response = await app.inject({ method: "GET", url: "/health" });

    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({ status: "degraded", db: true, storage: false });
  });

  it("reports the configured ttsProvider without leaking any key", async () => {
    const db = createInMemoryDb();
    dbsToClose.push(db);
    const storageRoot = mkdtempSync(join(tmpdir(), "obsidian-radio-health-tts-"));
    tempDirsToRemove.push(storageRoot);
    process.env.TTS_PROVIDER = "deepseek";
    process.env.DEEPSEEK_API_KEY = "should-not-appear";

    const app = await buildApp({ db, storageRoot });
    appsToClose.push(app);

    const response = await app.inject({ method: "GET", url: "/health" });
    const body = response.body;

    expect(response.json().ttsProvider).toBe("deepseek");
    expect(body).not.toContain("should-not-appear");
    expect(body).not.toContain("DEEPSEEK_API_KEY");
  });
});

describe("settings ttsProvider", () => {
  const appsToClose: Array<Awaited<ReturnType<typeof buildApp>>> = [];
  const dbsToClose: Array<ReturnType<typeof createInMemoryDb>> = [];

  afterEach(async () => {
    while (appsToClose.length > 0) {
      await appsToClose.pop()?.close();
    }

    while (dbsToClose.length > 0) {
      dbsToClose.pop()?.close();
    }

    delete process.env.TTS_PROVIDER;
  });

  const buildAuthedApp = async () => {
    const db = createInMemoryDb();
    dbsToClose.push(db);
    const app = await buildApp({ db });
    appsToClose.push(app);
    const login = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { password: "change-me" }
    });

    return { app, cookie: `session=${login.cookies[0]?.value}` };
  };

  it("defaults to edge when TTS_PROVIDER is unset", async () => {
    const { app, cookie } = await buildAuthedApp();
    const response = await app.inject({ method: "GET", url: "/settings", headers: { cookie } });

    expect(response.json().ttsProvider).toBe("edge");
  });

  it("reports deepseek when TTS_PROVIDER=deepseek", async () => {
    process.env.TTS_PROVIDER = "deepseek";
    const { app, cookie } = await buildAuthedApp();
    const response = await app.inject({ method: "GET", url: "/settings", headers: { cookie } });

    expect(response.json().ttsProvider).toBe("deepseek");
  });

  it("offers both DeepSeek voices and rejects Edge voices while DeepSeek is active", async () => {
    process.env.TTS_PROVIDER = "deepseek";
    const { app, cookie } = await buildAuthedApp();
    const headers = { cookie };
    const response = await app.inject({ method: "GET", url: "/settings", headers });
    expect(response.json().availableVoices.map((v: { id: string }) => v.id)).toEqual(["tide", "stella"]);
    for (const defaultVoice of ["tide", "stella"]) {
      const saved = await app.inject({ method: "PUT", url: "/settings", headers, payload: { defaultVoice } });
      expect(saved.json().defaultVoice).toBe(defaultVoice);
      const settings = await app.inject({ method: "GET", url: "/settings", headers });
      expect(settings.json().defaultVoice).toBe(defaultVoice);
    }
    const preview = await app.inject({
      method: "POST", url: "/media/voice-preview", headers, payload: { voiceId: "zh-CN-XiaoxiaoNeural" }
    });
    expect(preview.statusCode).toBe(400);
  });

  it("returns ttsProvider on settings writes too", async () => {
    process.env.TTS_PROVIDER = "deepseek";
    const { app, cookie } = await buildAuthedApp();
    const response = await app.inject({
      method: "PUT",
      url: "/settings",
      headers: { cookie },
      payload: { eligibleFolders: ["01_人性与社会"] }
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().ttsProvider).toBe("deepseek");
  });
});

describe("body limit", () => {
  const appsToClose: Array<Awaited<ReturnType<typeof buildApp>>> = [];
  const dbsToClose: Array<ReturnType<typeof createInMemoryDb>> = [];

  afterEach(async () => {
    while (appsToClose.length > 0) {
      await appsToClose.pop()?.close();
    }

    while (dbsToClose.length > 0) {
      dbsToClose.pop()?.close();
    }
  });

  it("defaults to 20 MB to match nginx client_max_body_size", async () => {
    const db = createInMemoryDb();
    dbsToClose.push(db);
    const app = await buildApp({ db });
    appsToClose.push(app);

    expect(DEFAULT_BODY_LIMIT).toBe(20 * 1024 * 1024);
    expect(app.initialConfig.bodyLimit).toBe(20 * 1024 * 1024);
  });

  it("returns 413 for payloads above the configured limit", async () => {
    const db = createInMemoryDb();
    dbsToClose.push(db);
    const app = await buildApp({ db, bodyLimit: 1024 });
    appsToClose.push(app);
    const login = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { password: "change-me" }
    });
    const response = await app.inject({
      method: "POST",
      url: "/uploads",
      headers: { cookie: `session=${login.cookies[0]?.value}` },
      payload: {
        filename: "big.md",
        content: "x".repeat(4096),
        contentType: "text/markdown"
      }
    });

    expect(response.statusCode).toBe(413);
  });

  it("accepts a note larger than the old 1 MB Fastify default", async () => {
    const db = createInMemoryDb();
    dbsToClose.push(db);
    const app = await buildApp({ db });
    appsToClose.push(app);
    const login = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { password: "change-me" }
    });
    const response = await app.inject({
      method: "POST",
      url: "/uploads",
      headers: { cookie: `session=${login.cookies[0]?.value}` },
      payload: {
        filename: "long-note.md",
        content: "长".repeat(700 * 1024),
        contentType: "text/markdown"
      }
    });

    expect(response.statusCode).toBe(201);
  });
});
