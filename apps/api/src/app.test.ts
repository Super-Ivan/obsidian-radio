import { afterEach, describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import { fileURLToPath } from "node:url";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";

import { defaultEligibleFolders } from "@obsidian-radio/core/src/index";
import {
  createDatabaseClient,
  createInMemoryDb,
  createRepositories
} from "@obsidian-radio/db/src/index";

import { buildApp, defaultDbPath } from "./app";

const loginCookie = async (app: Awaited<ReturnType<typeof buildApp>>) => {
  const login = await app.inject({
    method: "POST",
    url: "/auth/login",
    payload: { password: "change-me" }
  });

  return `session=${login.cookies[0]?.value}`;
};

describe("api", () => {
  const appsToClose: Array<Awaited<ReturnType<typeof buildApp>>> = [];
  const dbsToClose: Array<ReturnType<typeof createInMemoryDb>> = [];
  const tempDirsToRemove: string[] = [];

  afterEach(async () => {
    delete process.env.ELIGIBLE_FOLDERS;

    while (appsToClose.length > 0) {
      const app = appsToClose.pop();
      await app?.close();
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

  it("logs in and queues an interactive generation job", async () => {
    const db = createInMemoryDb();
    dbsToClose.push(db);

    const app = await buildApp({ db });
    appsToClose.push(app);

    const login = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { password: "change-me" }
    });

    const cookie = login.cookies[0]?.value;
    const upload = await app.inject({
      method: "POST",
      url: "/uploads",
      headers: { cookie: `session=${cookie}` },
      payload: {
        filename: "projects.md",
        content: "# Projects\n\nShip the current task.",
        contentType: "text/markdown"
      }
    });
    const generate = await app.inject({
      method: "POST",
      url: "/generate",
      headers: { cookie: `session=${cookie}` },
      payload: { consent: process.env.TTS_PROVIDER === "deepseek" ? "deepseek" : "edge",
        mode: "interactive",
        mood: "focused",
        theme: "projects",
        uploadIds: [upload.json().upload.id]
      }
    });

    expect(login.statusCode).toBe(204);
    expect(cookie).toBeTruthy();
    expect(upload.statusCode).toBe(201);
    expect(generate.statusCode).toBe(202);
    expect(generate.json()).toMatchObject({
      status: "queued",
      mode: "interactive",
      intent: {
        mood: "focused",
        theme: "Projects"
      }
    });
  });

  it("creates a v2 studio snapshot from pasted text while preserving source, material, script, and audio layers", async () => {
    const db = createInMemoryDb();
    dbsToClose.push(db);

    const app = await buildApp({ db });
    appsToClose.push(app);

    const login = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { password: "change-me" }
    });
    const cookie = login.cookies[0]?.value;
    const create = await app.inject({
      method: "POST",
      url: "/v2/studio/from-text",
      headers: { cookie: `session=${cookie}` },
      payload: {
        title: "AI 投资观察",
        rawContent:
          "# AI 投资观察\n\n总结：资本正在向确定性场景集中。\n\n| 方向 | 变化 |\n| --- | --- |\n| 基础模型 | 单笔金额变大 |\n| 应用层 | 更靠近收入 |"
      }
    });
    const latest = await app.inject({
      method: "GET",
      url: "/v2/studio/latest",
      headers: { cookie: `session=${cookie}` }
    });

    expect(create.statusCode).toBe(201);
    expect(create.json()).toMatchObject({
      snapshot: {
        sourceItem: {
          sourceType: "manual_paste",
          title: "AI 投资观察",
          rawContent: expect.stringContaining("资本正在向确定性场景集中")
        },
        materialDraft: {
          status: "ready_for_script",
          blocks: expect.arrayContaining([
            expect.objectContaining({
              sourceItemId: expect.any(String),
              strategy: expect.any(String)
            })
          ])
        },
        scriptDraft: {
          scriptType: "single_narration",
          fullScript: expect.stringContaining("今天这期，讲《AI 投资观察》")
        },
        audioRendition: {
          provider: "edge_tts",
          voiceId: "zh-CN-YunyangNeural",
          status: "script_ready"
        }
      }
    });
    expect(latest.statusCode).toBe(200);
    expect(latest.json().snapshot.scriptDraft.id).toBe(create.json().snapshot.scriptDraft.id);
  });

  it("rejects unauthenticated v2 studio creation", async () => {
    const db = createInMemoryDb();
    dbsToClose.push(db);

    const app = await buildApp({ db });
    appsToClose.push(app);

    const response = await app.inject({
      method: "POST",
      url: "/v2/studio/from-text",
      payload: {
        title: "未登录素材",
        rawContent: "这段内容不应该在未登录时进入 v2 studio。"
      }
    });

    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({ error: "unauthorized" });
  });

  it("queues independent episodes in upload order and rejects invalid batches atomically", async () => {
    const db = createInMemoryDb();
    dbsToClose.push(db);
    const app = await buildApp({ db });
    appsToClose.push(app);
    const headers = { cookie: await loginCookie(app) };
    const repos = createRepositories(db);
    const uploadIds = [];
    for (const name of ["甲", "乙"]) {
      const response = await app.inject({
        method: "POST", url: "/uploads", headers,
        payload: { filename: name + ".md", content: "# " + name + "\n\n正文" + name }
      });
      uploadIds.push(response.json().upload.id);
    }
    const generate = (ids: unknown) => app.inject({
      method: "POST", url: "/generate", headers, payload: { consent: process.env.TTS_PROVIDER === "deepseek" ? "deepseek" : "edge", mode: "interactive", uploadIds: ids }
    });
    for (const ids of [[], "bad", [...uploadIds, "missing"], [uploadIds[0], uploadIds[0]]]) {
      expect((await generate(ids)).statusCode).toBe(400);
    }
    expect(await repos.jobs.listQueued("default-user")).toHaveLength(0);
    const response = await generate(uploadIds);
    expect(response.statusCode).toBe(202);
    const { episodes, programId } = response.json();
    expect(episodes).toHaveLength(2);
    expect(episodes[0].programId).toBe(programId);
    const removal = await app.inject({ method: "DELETE", url: "/programs/" + programId, headers });
    expect(removal.statusCode).toBe(409);
    const jobs = await repos.jobs.listQueued("default-user");
    expect(jobs).toHaveLength(2);
    for (const [index, name] of ["甲", "乙"].entries()) {
      const job = jobs.find((item) => item.id === episodes[index].jobId);
      expect(job?.payload).toMatchObject({
        theme: name, programId: episodes[index].programId, uploadIds: [uploadIds[index]],
        uploads: [{ filename: name + ".md", content: "# " + name + "\n\n正文" + name }]
      });
    }
    expect((await generate(uploadIds)).statusCode).toBe(400);
  });

  it("uses a one-off authorized scope without persisting it", async () => {
    const db = createInMemoryDb();
    dbsToClose.push(db);
    const vaultRoot = mkdtempSync(join(tmpdir(), "radio-scope-"));
    tempDirsToRemove.push(vaultRoot);
    process.env.ELIGIBLE_FOLDERS = "常用,本次";
    mkdirSync(join(vaultRoot, "本次"));
    writeFileSync(join(vaultRoot, "本次", "note.md"), "# 样稿\n" + "内容".repeat(400));
    const app = await buildApp({ db, vaultRoot });
    appsToClose.push(app);
    const headers = { cookie: await loginCookie(app) };
    const save = (eligibleFolders: string[]) => app.inject({
      method: "PUT", url: "/settings", headers, payload: { eligibleFolders }
    });
    expect((await save(["常用"])).statusCode).toBe(200);
    expect((await save(["无权限"])).statusCode).toBe(400);
    const generate = (folders: string[]) => app.inject({
      method: "POST", url: "/generate", headers, payload: { consent: process.env.TTS_PROVIDER === "deepseek" ? "deepseek" : "edge", mode: "interactive", folders }
    });
    for (const folders of [[], ["无权限"], ["../本次"]]) expect((await generate(folders)).statusCode).toBe(400);
    expect((await generate(["本次"])).statusCode).toBe(202);
    const repos = createRepositories(db);
    expect((await repos.settings.get("default-user")).eligibleFolders).toEqual(["常用"]);
    expect(repos.jobs.vaultHistory("default-user").map(row=>row.filename)).toEqual(["本次/note.md"]);
    expect((await generate(["本次"])).statusCode).toBe(400);
    const job = await repos.jobs.claimNext("default-user");
    await repos.jobs.fail({ ...job!, status: "failed" });
    expect((await generate(["本次"])).statusCode).toBe(202);
  });

  it("queues generation from the configured vault folders when no uploads are provided", async () => {
    const db = createInMemoryDb();
    dbsToClose.push(db);

    const vaultRoot = mkdtempSync(join(tmpdir(), "obsidian-radio-vault-"));
    tempDirsToRemove.push(vaultRoot);
    mkdirSync(join(vaultRoot, "AI Notes"), { recursive: true });
    writeFileSync(
      join(vaultRoot, "AI Notes", "agent-observations.md"),
      `# AI Agent 应用观察\n\n#radio\n\n${"这是一篇比较长的中文笔记，用来验证目录范围生成会优先读取真实 vault 内容，而不是继续播报占位摘要。".repeat(20)}`
    );

    const app = await buildApp({ db, vaultRoot });
    appsToClose.push(app);

    const login = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { password: "change-me" }
    });
    const cookie = login.cookies[0]?.value;

    const settingsUpdate = await app.inject({
      method: "PUT",
      url: "/settings",
      headers: { cookie: `session=${cookie}` },
      payload: {
        eligibleFolders: ["AI Notes"],
        preferUnheardNotes: true,
        defaultMode: "interactive"
      }
    });
    const generate = await app.inject({
      method: "POST",
      url: "/generate",
      headers: { cookie: `session=${cookie}` },
      payload: { consent: process.env.TTS_PROVIDER === "deepseek" ? "deepseek" : "edge",
        mode: "interactive",
        mood: "focused"
      }
    });

    expect(settingsUpdate.statusCode).toBe(200);
    expect(generate.statusCode).toBe(202);
    expect(generate.json()).toMatchObject({
      mode: "interactive",
      intent: {
        mood: "focused",
        theme: "AI Agent 应用观察"
      }
    });

    const queuedJobs = await createRepositories(db).jobs.listQueued("default-user");
    expect(queuedJobs).toHaveLength(1);
    expect(queuedJobs[0]).toMatchObject({
      payload: {
        theme: "AI Agent 应用观察",
        uploads: [
          expect.objectContaining({
            filename: "AI Notes/agent-observations.md"
          })
        ]
      }
    });
  });

  it("queues different vault notes across repeated folder-only generation requests", async () => {
    const db = createInMemoryDb();
    dbsToClose.push(db);

    const vaultRoot = mkdtempSync(join(tmpdir(), "obsidian-radio-rotating-vault-"));
    tempDirsToRemove.push(vaultRoot);
    mkdirSync(join(vaultRoot, "AI Notes"), { recursive: true });
    writeFileSync(
      join(vaultRoot, "AI Notes", "first.md"),
      `# 第一篇\n\n${"这是一篇适合播报的中文笔记内容。".repeat(180)}`
    );
    writeFileSync(
      join(vaultRoot, "AI Notes", "second.md"),
      `# 第二篇\n\n${"这是另一篇适合播报的中文笔记内容。".repeat(170)}`
    );

    const app = await buildApp({ db, vaultRoot });
    appsToClose.push(app);

    const login = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { password: "change-me" }
    });
    const cookie = login.cookies[0]?.value;

    await app.inject({
      method: "PUT",
      url: "/settings",
      headers: { cookie: `session=${cookie}` },
      payload: {
        eligibleFolders: ["AI Notes"],
        preferUnheardNotes: true,
        defaultMode: "interactive"
      }
    });

    const first = await app.inject({
      method: "POST",
      url: "/generate",
      headers: { cookie: `session=${cookie}` },
      payload: { consent: process.env.TTS_PROVIDER === "deepseek" ? "deepseek" : "edge", mode: "interactive" }
    });
    const second = await app.inject({
      method: "POST",
      url: "/generate",
      headers: { cookie: `session=${cookie}` },
      payload: { consent: process.env.TTS_PROVIDER === "deepseek" ? "deepseek" : "edge", mode: "interactive" }
    });
    const queuedJobs = await createRepositories(db).jobs.listByOwner("default-user");
    const filenames = queuedJobs.flatMap((job) => {
      const uploads = job.payload.uploads;

      return Array.isArray(uploads)
        ? uploads
            .map((upload) =>
              upload && typeof upload === "object" && "filename" in upload
                ? upload.filename
                : null
            )
            .filter(Boolean)
        : [];
    });

    expect(first.statusCode).toBe(202);
    expect(second.statusCode).toBe(202);
    expect(new Set(filenames).size).toBe(2);
  });

  it("rejects folder-only generation when the selected vault folders contain no readable notes", async () => {
    const db = createInMemoryDb();
    dbsToClose.push(db);

    const vaultRoot = mkdtempSync(join(tmpdir(), "obsidian-radio-empty-vault-"));
    tempDirsToRemove.push(vaultRoot);
    mkdirSync(join(vaultRoot, "Empty Folder"), { recursive: true });

    const app = await buildApp({ db, vaultRoot });
    appsToClose.push(app);

    const login = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { password: "change-me" }
    });
    const cookie = login.cookies[0]?.value;

    const settingsUpdate = await app.inject({
      method: "PUT",
      url: "/settings",
      headers: { cookie: `session=${cookie}` },
      payload: {
        eligibleFolders: ["Empty Folder"],
        preferUnheardNotes: true,
        defaultMode: "interactive"
      }
    });
    const generate = await app.inject({
      method: "POST",
      url: "/generate",
      headers: { cookie: `session=${cookie}` },
      payload: { consent: process.env.TTS_PROVIDER === "deepseek" ? "deepseek" : "edge",
        mode: "interactive"
      }
    });

    expect(settingsUpdate.statusCode).toBe(200);
    expect(generate.statusCode).toBe(400);
    expect(generate.json()).toEqual({
      message: "当前目录范围内没有可用于播报的笔记，请先上传文件或调整目录范围"
    });
  });

  it("resolves the default sqlite path at the repo root", () => {
    expect(defaultDbPath).toBe(
      fileURLToPath(new URL("../../../obsidian-radio.sqlite", import.meta.url))
    );
  });

  it("stores uploads after auth and exposes settings plus queued programs", async () => {
    const db = createInMemoryDb();
    dbsToClose.push(db);

    const app = await buildApp({ db });
    appsToClose.push(app);

    const login = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { password: "change-me" }
    });
    const cookie = login.cookies[0]?.value;

    const upload = await app.inject({
      method: "POST",
      url: "/uploads",
      headers: { cookie: `session=${cookie}` },
      payload: {
        filename: "projects.md",
        content: "# Projects\n\nShip task 5.",
        contentType: "text/markdown"
      }
    });
    const settings = await app.inject({
      method: "GET",
      url: "/settings",
      headers: { cookie: `session=${cookie}` }
    });
    const programs = await app.inject({
      method: "GET",
      url: "/programs",
      headers: { cookie: `session=${cookie}` }
    });

    expect(upload.statusCode).toBe(201);
    expect(upload.json()).toMatchObject({
      upload: {
        filename: "projects.md",
        contentType: "text/markdown"
      }
    });
    expect(settings.statusCode).toBe(200);
    expect(settings.json()).toMatchObject({
      availableFolders: [...defaultEligibleFolders],
      eligibleFolders: [],
      defaultVoice: "zh-CN-YunyangNeural"
    });
    expect(settings.json().availableVoices).toEqual([
      expect.objectContaining({ id: "zh-CN-XiaoxiaoNeural", label: "晓晓", gender: "female" }),
      expect.objectContaining({ id: "zh-CN-XiaoyiNeural", label: "晓伊", gender: "female" }),
      expect.objectContaining({ id: "zh-CN-YunjianNeural", label: "云健", gender: "male" }),
      expect.objectContaining({ id: "zh-CN-YunxiNeural", label: "云希", gender: "male" }),
      expect.objectContaining({ id: "zh-CN-YunxiaNeural", label: "云夏", gender: "male" }),
      expect.objectContaining({ id: "zh-CN-YunyangNeural", label: "云扬", gender: "male" })
    ]);
    expect(programs.statusCode).toBe(200);
    expect(programs.json()).toEqual([]);
  });

  it("uses ELIGIBLE_FOLDERS from the environment when the database has no saved settings", async () => {
    process.env.ELIGIBLE_FOLDERS = "Folder A, Folder B/sub";

    const db = createInMemoryDb();
    dbsToClose.push(db);

    const app = await buildApp({ db });
    appsToClose.push(app);

    const cookie = await loginCookie(app);
    const settings = await app.inject({
      method: "GET",
      url: "/settings",
      headers: { cookie }
    });

    expect(settings.statusCode).toBe(200);
    expect(settings.json()).toMatchObject({
      availableFolders: ["Folder A", "Folder B/sub"],
      eligibleFolders: ["Folder A", "Folder B/sub"],
      defaultVoice: "zh-CN-YunyangNeural"
    });
    expect(settings.json().availableVoices).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "zh-CN-YunyangNeural"
        })
      ])
    );
  });

  it("rejects anonymous uploads", async () => {
    const db = createInMemoryDb();
    dbsToClose.push(db);

    const app = await buildApp({ db });
    appsToClose.push(app);

    const upload = await app.inject({
      method: "POST",
      url: "/uploads",
      payload: {
        filename: "projects.md",
        content: "# Projects\n\nShip task 5.",
        contentType: "text/markdown"
      }
    });

    expect(upload.statusCode).toBe(401);
    expect(upload.json()).toEqual({ error: "unauthorized" });
  });

  it("serves generated audio with no-store caching headers", async () => {
    const storageRoot = mkdtempSync(join(tmpdir(), "obsidian-radio-audio-"));
    const audioDir = join(storageRoot, "audio");
    mkdirSync(audioDir, { recursive: true });
    writeFileSync(join(audioDir, "sample.mp3"), "demo-audio");

    const app = await buildApp({
      db: createInMemoryDb(),
      storageRoot
    });
    appsToClose.push(app);

    const cookie = await loginCookie(app);
    const response = await app.inject({
      method: "GET",
      url: "/media/audio/sample.mp3",
      headers: { cookie }
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.headers["content-type"]).toContain("audio/mpeg");
  });

  it("serves generated audio with byte range support and content length", async () => {
    const storageRoot = mkdtempSync(join(tmpdir(), "obsidian-radio-audio-range-"));
    const audioDir = join(storageRoot, "audio");
    mkdirSync(audioDir, { recursive: true });
    writeFileSync(join(audioDir, "sample.mp3"), Buffer.from("demo-audio"));

    const app = await buildApp({
      db: createInMemoryDb(),
      storageRoot
    });
    appsToClose.push(app);

    const cookie = await loginCookie(app);
    const full = await app.inject({
      method: "GET",
      url: "/media/audio/sample.mp3",
      headers: { cookie }
    });
    const partial = await app.inject({
      method: "GET",
      url: "/media/audio/sample.mp3",
      headers: {
        cookie,
        range: "bytes=0-3"
      }
    });

    expect(full.statusCode).toBe(200);
    expect(full.headers["content-length"]).toBe("10");
    expect(full.headers["accept-ranges"]).toBe("bytes");
    expect(partial.statusCode).toBe(206);
    expect(partial.headers["content-range"]).toBe("bytes 0-3/10");
    expect(partial.headers["content-length"]).toBe("4");
    expect(partial.rawPayload.toString()).toBe("demo");
    const range = (value:string)=>app.inject({method:"GET",url:"/media/audio/sample.mp3",headers:{cookie,range:value}});
    const suffix=await range("bytes=-5");
    expect(suffix.headers["content-range"]).toBe("bytes 5-9/10");
    expect(suffix.rawPayload.toString()).toBe("audio");
    expect((await range("bytes=-")).statusCode).toBe(416);
    expect((await range("bytes=-0")).statusCode).toBe(416);
  });

  it("hides legacy corrupted demo programs from the library response", async () => {
    const db = createInMemoryDb();
    dbsToClose.push(db);
    const repositories = createRepositories(db);

    await repositories.programs.create({
      ownerId: "default-user",
      mode: "interactive",
      title: "即时节目：????",
      summary: "??风格的即时收听节目",
      status: "ready",
      audioUrl: null
    });
    await repositories.programs.create({
      ownerId: "default-user",
      mode: "interactive",
      title: "即时节目：正常节目",
      summary: "正常摘要",
      status: "ready",
      audioUrl: "/media/audio/ok.mp3"
    });

    const app = await buildApp({ db });
    appsToClose.push(app);

    const cookie = await loginCookie(app);
    const programs = await app.inject({
      method: "GET",
      url: "/programs",
      headers: { cookie }
    });

    expect(programs.statusCode).toBe(200);
    expect(programs.json()).toEqual([
      expect.objectContaining({
        title: "即时节目：正常节目"
      })
    ]);
  });

  it("rejects generation when requested uploads are missing from the local cache", async () => {
    const db = createInMemoryDb();
    dbsToClose.push(db);

    const app = await buildApp({ db });
    appsToClose.push(app);

    const login = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { password: "change-me" }
    });

    const cookie = login.cookies[0]?.value;
    const generate = await app.inject({
      method: "POST",
      url: "/generate",
      headers: { cookie: `session=${cookie}` },
      payload: { consent: process.env.TTS_PROVIDER === "deepseek" ? "deepseek" : "edge",
        mode: "interactive",
        theme: "projects",
        uploadIds: ["missing-upload-1", "missing-upload-2"]
      }
    });

    expect(generate.statusCode).toBe(400);
    expect(generate.json()).toEqual({
      message: "存在未找到的上传内容",
      uploadIds: ["missing-upload-1", "missing-upload-2"]
    });
  });

  it("persists queued programs and jobs across app instances", async () => {
    const db = createInMemoryDb();
    dbsToClose.push(db);

    const appA = await buildApp({ db });
    const appB = await buildApp({ db });
    appsToClose.push(appA, appB);

    const login = await appA.inject({
      method: "POST",
      url: "/auth/login",
      payload: { password: "change-me" }
    });
    const cookie = login.cookies[0]?.value;
    const upload = await appA.inject({
      method: "POST",
      url: "/uploads",
      headers: { cookie: `session=${cookie}` },
      payload: {
        filename: "projects.md",
        content: "# Projects",
        contentType: "text/markdown"
      }
    });

    const generate = await appA.inject({
      method: "POST",
      url: "/generate",
      headers: { cookie: `session=${cookie}` },
      payload: { consent: process.env.TTS_PROVIDER === "deepseek" ? "deepseek" : "edge",
        mode: "interactive",
        theme: "projects",
        uploadIds: [upload.json().upload.id]
      }
    });
    const programs = await appB.inject({
      method: "GET",
      url: "/programs",
      headers: { cookie: `session=${cookie}` }
    });

    expect(generate.statusCode).toBe(202);
    expect(programs.statusCode).toBe(200);
    expect(programs.json()).toMatchObject([
      {
        id: generate.json().programId,
        mode: "interactive",
        title: "即时节目：Projects",
        status: "queued",
        audioUrl: null
      }
    ]);
  });

  it("snapshots uploads and effective settings into durable queued jobs across restart", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "obsidian-radio-api-"));
    const dbPath = join(tempDir, "api.sqlite");
    tempDirsToRemove.push(tempDir);

    const appA = await buildApp({ dbPath });
    appsToClose.push(appA);

    const login = await appA.inject({
      method: "POST",
      url: "/auth/login",
      payload: { password: "change-me" }
    });
    const cookie = login.cookies[0]?.value;

    const upload = await appA.inject({
      method: "POST",
      url: "/uploads",
      headers: { cookie: `session=${cookie}` },
      payload: {
        filename: "projects.md",
        content: "# Projects\n\nShip task 6.",
        contentType: "text/markdown"
      }
    });
    const settingsUpdate = await appA.inject({
      method: "PUT",
      url: "/settings",
      headers: { cookie: `session=${cookie}` },
      payload: {
        eligibleFolders: ["Projects", "Inbox"],
        preferUnheardNotes: false,
        defaultMode: "interactive"
      }
    });
    const generate = await appA.inject({
      method: "POST",
      url: "/generate",
      headers: { cookie: `session=${cookie}` },
      payload: { consent: process.env.TTS_PROVIDER === "deepseek" ? "deepseek" : "edge",
        mode: "interactive",
        theme: "projects",
        mood: "focused",
        uploadIds: [upload.json().upload.id]
      }
    });

    expect(upload.statusCode).toBe(201);
    expect(settingsUpdate.statusCode).toBe(200);
    expect(generate.statusCode).toBe(202);

    await appA.close();
    appsToClose.pop();

    const appB = await buildApp({ dbPath });
    appsToClose.push(appB);

    const sqlite = new Database(dbPath);

    try {
      const repo = createRepositories(createDatabaseClient(sqlite));
      const queuedJobs = await repo.jobs.listQueued("default-user");

      expect(queuedJobs).toHaveLength(1);
      expect(queuedJobs[0]).toMatchObject({
        kind: "generate_program",
        payload: {
          programId: generate.json().programId,
          mode: "interactive",
          theme: "Projects",
          mood: "focused",
          voice: "zh-CN-YunyangNeural",
          settings: {
            eligibleFolders: ["Projects", "Inbox"],
            preferUnheardNotes: false,
            defaultMode: "interactive"
          },
          uploads: [
            {
              id: upload.json().upload.id,
              filename: "projects.md",
              contentType: "text/markdown",
              content: "# Projects\n\nShip task 6."
            }
          ]
        }
      });
    } finally {
      sqlite.close();
    }
  });

  it("snapshots the saved default voice into queued generation payloads", async () => {
    const db = createInMemoryDb();
    dbsToClose.push(db);

    const app = await buildApp({ db });
    appsToClose.push(app);

    const login = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { password: "change-me" }
    });
    const cookie = login.cookies[0]?.value;

    const upload = await app.inject({
      method: "POST",
      url: "/uploads",
      headers: { cookie: `session=${cookie}` },
      payload: {
        filename: "voice.md",
        content: "# Voice\n\nUse the saved default voice.",
        contentType: "text/markdown"
      }
    });
    const settingsUpdate = await app.inject({
      method: "PUT",
      url: "/settings",
      headers: { cookie: `session=${cookie}` },
      payload: {
        defaultVoice: "zh-CN-XiaoxiaoNeural"
      }
    });
    const generate = await app.inject({
      method: "POST",
      url: "/generate",
      headers: { cookie: `session=${cookie}` },
      payload: { consent: process.env.TTS_PROVIDER === "deepseek" ? "deepseek" : "edge",
        mode: "interactive",
        uploadIds: [upload.json().upload.id]
      }
    });
    const queuedJobs = await createRepositories(db).jobs.listQueued("default-user");

    expect(settingsUpdate.statusCode).toBe(200);
    expect(generate.statusCode).toBe(202);
    expect(queuedJobs).toHaveLength(1);
    expect(queuedJobs[0]).toMatchObject({
      payload: {
        programId: generate.json().programId,
        voice: "zh-CN-XiaoxiaoNeural"
      }
    });
  });

  it("accepts a per-generation voice override without mutating settings", async () => {
    const db = createInMemoryDb();
    dbsToClose.push(db);

    const app = await buildApp({ db });
    appsToClose.push(app);

    const login = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { password: "change-me" }
    });
    const cookie = login.cookies[0]?.value;

    const upload = await app.inject({
      method: "POST",
      url: "/uploads",
      headers: { cookie: `session=${cookie}` },
      payload: {
        filename: "voice-override.md",
        content: "# Voice override\n\nUse a one-off voice.",
        contentType: "text/markdown"
      }
    });
    const generate = await app.inject({
      method: "POST",
      url: "/generate",
      headers: { cookie: `session=${cookie}` },
      payload: { consent: process.env.TTS_PROVIDER === "deepseek" ? "deepseek" : "edge",
        mode: "interactive",
        voice: "zh-CN-XiaoyiNeural",
        uploadIds: [upload.json().upload.id]
      }
    });
    const settings = await app.inject({
      method: "GET",
      url: "/settings",
      headers: { cookie: `session=${cookie}` }
    });
    const queuedJobs = await createRepositories(db).jobs.listQueued("default-user");

    expect(generate.statusCode).toBe(202);
    expect(settings.json()).toMatchObject({
      defaultVoice: "zh-CN-YunyangNeural"
    });
    expect(queuedJobs).toHaveLength(1);
    expect(queuedJobs[0]).toMatchObject({
      payload: {
        programId: generate.json().programId,
        voice: "zh-CN-XiaoyiNeural",
        settings: expect.objectContaining({
          defaultVoice: "zh-CN-YunyangNeural"
        })
      }
    });
  });

  it("honors a per-generation voice override for vault-backed generation", async () => {
    const db = createInMemoryDb();
    dbsToClose.push(db);

    const vaultRoot = mkdtempSync(join(tmpdir(), "obsidian-radio-vault-voice-"));
    tempDirsToRemove.push(vaultRoot);
    mkdirSync(join(vaultRoot, "AI Notes"), { recursive: true });
    writeFileSync(
      join(vaultRoot, "AI Notes", "voice.md"),
      `# Vault voice\n\n#radio\n\n${"Vault content repeated to pass the minimum length gate. 中文内容也需要够长才能入选，这段文字会被重复到 600 字以上。".repeat(20)}`
    );

    const app = await buildApp({ db, vaultRoot });
    appsToClose.push(app);

    const login = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { password: "change-me" }
    });
    const cookie = login.cookies[0]?.value;

    await app.inject({
      method: "PUT",
      url: "/settings",
      headers: { cookie: `session=${cookie}` },
      payload: {
        eligibleFolders: ["AI Notes"]
      }
    });
    const generate = await app.inject({
      method: "POST",
      url: "/generate",
      headers: { cookie: `session=${cookie}` },
      payload: { consent: process.env.TTS_PROVIDER === "deepseek" ? "deepseek" : "edge",
        mode: "interactive",
        voice: "zh-CN-YunxiaNeural"
      }
    });
    const queuedJobs = await createRepositories(db).jobs.listQueued("default-user");

    expect(generate.statusCode).toBe(202);
    expect(queuedJobs).toHaveLength(1);
    expect(queuedJobs[0]).toMatchObject({
      payload: {
        voice: "zh-CN-YunxiaNeural",
        uploads: [
          expect.objectContaining({
            filename: "AI Notes/voice.md"
          })
        ]
      }
    });
  });

  it("rejects unsupported per-generation voice overrides", async () => {
    const db = createInMemoryDb();
    dbsToClose.push(db);

    const app = await buildApp({ db });
    appsToClose.push(app);

    const login = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { password: "change-me" }
    });
    const cookie = login.cookies[0]?.value;

    const generate = await app.inject({
      method: "POST",
      url: "/generate",
      headers: { cookie: `session=${cookie}` },
      payload: { consent: process.env.TTS_PROVIDER === "deepseek" ? "deepseek" : "edge",
        mode: "interactive",
        voice: "zh-CN-XiaochenNeural"
      }
    });

    expect(generate.statusCode).toBe(400);
    expect(generate.json()).toEqual({
      message: "不支持的中文声音"
    });
  });

  it("persists settings across restart and serves them from the shared db", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "obsidian-radio-settings-"));
    const dbPath = join(tempDir, "api.sqlite");
    tempDirsToRemove.push(tempDir);

    const appA = await buildApp({ dbPath });
    appsToClose.push(appA);

    const login = await appA.inject({
      method: "POST",
      url: "/auth/login",
      payload: { password: "change-me" }
    });
    const cookie = login.cookies[0]?.value;
    const updated = await appA.inject({
      method: "PUT",
      url: "/settings",
      headers: { cookie: `session=${cookie}` },
      payload: {
        eligibleFolders: ["Projects"],
        preferUnheardNotes: false,
        defaultMode: "interactive",
        defaultVoice: "zh-CN-XiaoxiaoNeural"
      }
    });

    expect(updated.statusCode).toBe(200);
    expect(updated.json()).toMatchObject({
      availableFolders: [...defaultEligibleFolders],
      eligibleFolders: ["Projects"],
      preferUnheardNotes: false,
      defaultMode: "interactive",
      defaultVoice: "zh-CN-XiaoxiaoNeural"
    });
    expect(updated.json().availableVoices).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "zh-CN-XiaoxiaoNeural"
        })
      ])
    );

    await appA.close();
    appsToClose.pop();

    const appB = await buildApp({ dbPath });
    appsToClose.push(appB);

    const settings = await appB.inject({
      method: "GET",
      url: "/settings",
      headers: { cookie: `session=${cookie}` }
    });

    expect(settings.statusCode).toBe(200);
    expect(settings.json()).toMatchObject({
      availableFolders: [...defaultEligibleFolders],
      eligibleFolders: ["Projects"],
      preferUnheardNotes: false,
      defaultMode: "interactive",
      defaultVoice: "zh-CN-XiaoxiaoNeural"
    });
    expect(settings.json().availableVoices).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "zh-CN-XiaoxiaoNeural"
        })
      ])
    );
  });

  it("rejects blank default voice updates", async () => {
    const app = await buildApp({ db: createInMemoryDb() });
    appsToClose.push(app);

    const login = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { password: "change-me" }
    });
    const cookie = login.cookies[0]?.value;

    const emptyVoice = await app.inject({
      method: "PUT",
      url: "/settings",
      headers: { cookie: `session=${cookie}` },
      payload: {
        defaultVoice: ""
      }
    });
    const whitespaceVoice = await app.inject({
      method: "PUT",
      url: "/settings",
      headers: { cookie: `session=${cookie}` },
      payload: {
        defaultVoice: "   "
      }
    });
    const settings = await app.inject({
      method: "GET",
      url: "/settings",
      headers: { cookie: `session=${cookie}` }
    });

    expect(emptyVoice.statusCode).toBe(400);
    expect(whitespaceVoice.statusCode).toBe(400);
    expect(emptyVoice.json()).toEqual({
      message: "不支持的中文声音"
    });
    expect(whitespaceVoice.json()).toEqual({
      message: "不支持的中文声音"
    });
    expect(settings.statusCode).toBe(200);
    expect(settings.json()).toMatchObject({
      defaultVoice: "zh-CN-YunyangNeural"
    });
  });

  it("rejects anonymous voice preview requests", async () => {
    const app = await buildApp({ db: createInMemoryDb() });
    appsToClose.push(app);

    const response = await app.inject({
      method: "POST",
      url: "/media/voice-preview",
      payload: {
        voiceId: "zh-CN-YunjianNeural"
      }
    });

    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({ error: "unauthorized" });
  });

  it("creates a preview audio file for a supported Chinese voice", async () => {
    const storageRoot = mkdtempSync(join(tmpdir(), "obsidian-radio-voice-preview-"));
    tempDirsToRemove.push(storageRoot);

    const app = await buildApp({
      db: createInMemoryDb(),
      storageRoot,
      synthesizeVoicePreview: async ({ outputPath, voiceId }) => {
        mkdirSync(dirname(outputPath), { recursive: true });
        writeFileSync(outputPath, `preview:${voiceId}`);
      }
    });
    appsToClose.push(app);

    const login = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { password: "change-me" }
    });
    const cookie = login.cookies[0]?.value;

    const response = await app.inject({
      method: "POST",
      url: "/media/voice-preview",
      headers: { cookie: `session=${cookie}` },
      payload: {
        voiceId: "zh-CN-YunjianNeural"
      }
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      audioUrl: "/media/audio/preview-zh-CN-YunjianNeural.mp3"
    });

    const media = await app.inject({
      method: "GET",
      url: "/media/audio/preview-zh-CN-YunjianNeural.mp3",
      headers: { cookie: `session=${cookie}` }
    });

    expect(media.statusCode).toBe(200);
    expect(media.rawPayload.toString()).toBe("preview:zh-CN-YunjianNeural");
  });

  it("creates preview clips for all stable mainland Mandarin edge voices", async () => {
    const storageRoot = mkdtempSync(join(tmpdir(), "obsidian-radio-voice-preview-all-"));
    tempDirsToRemove.push(storageRoot);
    const requestedVoices: string[] = [];

    const app = await buildApp({
      db: createInMemoryDb(),
      storageRoot,
      synthesizeVoicePreview: async ({ outputPath, voiceId }) => {
        requestedVoices.push(voiceId);
        mkdirSync(dirname(outputPath), { recursive: true });
        writeFileSync(outputPath, `preview:${voiceId}`);
      }
    });
    appsToClose.push(app);

    const login = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { password: "change-me" }
    });
    const cookie = login.cookies[0]?.value;
    const voiceIds = [
      "zh-CN-XiaoxiaoNeural",
      "zh-CN-XiaoyiNeural",
      "zh-CN-YunjianNeural",
      "zh-CN-YunxiNeural",
      "zh-CN-YunxiaNeural",
      "zh-CN-YunyangNeural"
    ];

    for (const voiceId of voiceIds) {
      const response = await app.inject({
        method: "POST",
        url: "/media/voice-preview",
        headers: { cookie: `session=${cookie}` },
        payload: { voiceId }
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        audioUrl: `/media/audio/preview-${voiceId}.mp3`
      });
    }

    expect(requestedVoices).toEqual(voiceIds);
  });

  it("serves generated audio files from the shared storage root", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "obsidian-radio-media-"));
    const dbPath = join(tempDir, "api.sqlite");
    const storageRoot = join(tempDir, "storage");
    const audioDir = join(storageRoot, "audio");
    tempDirsToRemove.push(tempDir);

    mkdirSync(audioDir, { recursive: true });
    writeFileSync(join(audioDir, "program-1.mp3"), Buffer.from("fake mp3 bytes"));

    const app = await buildApp({ dbPath, storageRoot });
    appsToClose.push(app);

    const cookie = await loginCookie(app);
    const media = await app.inject({
      method: "GET",
      url: "/media/audio/program-1.mp3",
      headers: { cookie }
    });

    expect(media.statusCode).toBe(200);
    expect(media.headers["content-type"]).toContain("audio/mpeg");
    expect(media.rawPayload.toString()).toBe("fake mp3 bytes");
  });

  it("lists active and archived programs separately and excludes archived items from today", async () => {
    const db = createInMemoryDb();
    dbsToClose.push(db);
    const repositories = createRepositories(db);

    const archived = await repositories.programs.create({
      ownerId: "default-user",
      mode: "daily",
      title: "Archived daily program",
      summary: "Archived summary",
      status: "ready",
      audioUrl: "/media/audio/archived.mp3",
      transcript: { sourceTitle: "Note", fullScript: "Private script", segments: [] }
    });
    await repositories.programs.update({
      id: archived.id,
      archivedAt: "2026-05-30T09:00:00.000Z"
    });
    await repositories.programs.create({
      ownerId: "default-user",
      mode: "interactive",
      title: "Active program",
      summary: "Active summary",
      status: "ready",
      audioUrl: "/media/audio/active.mp3"
    });

    const app = await buildApp({ db });
    appsToClose.push(app);

    const cookie = await loginCookie(app);
    const allPrograms = await app.inject({
      method: "GET",
      url: "/programs",
      headers: { cookie }
    });
    const activePrograms = await app.inject({
      method: "GET",
      url: "/programs?view=active",
      headers: { cookie }
    });
    const archivedPrograms = await app.inject({
      method: "GET",
      url: "/programs?view=archived",
      headers: { cookie }
    });
    const today = await app.inject({
      method: "GET",
      url: "/programs/today",
      headers: { cookie }
    });

    const short = await app.inject({
      url: "/programs?view=archived&fields=summary", headers: { cookie }
    });
    expect(short.json()).toEqual([
      expect.objectContaining({ id: archived.id, transcript: null, transcriptDeferred: true })
    ]);
    const detail = await app.inject({
      url: `/programs/${archived.id}/transcript`, headers: { cookie }
    });
    expect(detail.json().transcript.fullScript).toBe("Private script");
    expect(archivedPrograms.json()[0].transcript).toEqual(detail.json().transcript);
    expect((await app.inject({
      url: "/programs/missing/transcript", headers: { cookie }
    })).statusCode).toBe(404);

    expect(allPrograms.statusCode).toBe(200);
    expect(allPrograms.json()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ title: "Archived daily program", archivedAt: expect.any(String) }),
        expect.objectContaining({ title: "Active program", archivedAt: null })
      ])
    );
    expect(activePrograms.json()).toEqual([
      expect.objectContaining({ title: "Active program", archivedAt: null })
    ]);
    expect(archivedPrograms.json()).toEqual([
      expect.objectContaining({ title: "Archived daily program", archivedAt: expect.any(String) })
    ]);
    expect(today.json()).toMatchObject({
      id: "today",
      title: "今天还没有节目"
    });
  });

  it("archives, restores, and deletes programs through authenticated routes", async () => {
    const db = createInMemoryDb();
    dbsToClose.push(db);
    const repositories = createRepositories(db);

    const first = await repositories.programs.create({
      ownerId: "default-user",
      mode: "interactive",
      title: "First program",
      summary: "First summary",
      status: "ready",
      audioUrl: "/media/audio/first.mp3"
    });
    const second = await repositories.programs.create({
      ownerId: "default-user",
      mode: "interactive",
      title: "Second program",
      summary: "Second summary",
      status: "ready",
      audioUrl: "/media/audio/second.mp3"
    });

    const app = await buildApp({ db });
    appsToClose.push(app);

    const login = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { password: "change-me" }
    });
    const cookie = login.cookies[0]?.value;

    const archive = await app.inject({
      method: "PATCH",
      url: `/programs/${first.id}/archive`,
      headers: { cookie: `session=${cookie}` }
    });
    const archivedView = await app.inject({
      method: "GET",
      url: "/programs?view=archived",
      headers: { cookie: `session=${cookie}` }
    });
    const restore = await app.inject({
      method: "PATCH",
      url: `/programs/${first.id}/restore`,
      headers: { cookie: `session=${cookie}` }
    });
    const remove = await app.inject({
      method: "DELETE",
      url: `/programs/${second.id}`,
      headers: { cookie: `session=${cookie}` }
    });
    const remaining = await app.inject({
      method: "GET",
      url: "/programs",
      headers: { cookie: `session=${cookie}` }
    });

    expect(archive.statusCode).toBe(200);
    expect(archive.json()).toMatchObject({
      program: {
        id: first.id,
        archivedAt: expect.any(String)
      }
    });
    expect(archivedView.json()).toEqual([
      expect.objectContaining({ id: first.id, archivedAt: expect.any(String) })
    ]);
    expect(restore.statusCode).toBe(200);
    expect(restore.json()).toMatchObject({
      program: {
        id: first.id,
        archivedAt: null
      }
    });
    expect(remove.statusCode).toBe(204);
    expect(remaining.json()).toEqual([
      expect.objectContaining({ id: first.id })
    ]);
  });
});
