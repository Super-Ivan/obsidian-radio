import { describe, expect, it, vi } from "vitest";
import { fileURLToPath } from "node:url";
import { createInMemoryDb, createRepositories } from "@obsidian-radio/db/src/index";

import { createDailyGenerationPayload, queueDailyGenerationIfNeeded, shouldRunDailyScheduleAt } from "./daily";

/**
 * P0 选文策略要求正文（去空白）≥ MIN_NOTE_CHARACTERS = 600 字，
 * 这里用长正文夹具，避免测试笔记短于下限而被过滤。
 */
const LONG_NOTE_BODY =
  "这是一段用于测试的中文正文，覆盖选文下限、排序和去重逻辑，内容本身没有业务含义。".repeat(30);
import {
  createConfiguredSynthesizer,
  createDeepSeekSynthesizer,
  defaultDbPath,
  processFailedJob,
  processQueuedJob,
  runGenerationCycle,
  runWorkerLoop
} from "./worker";
import type { FfmpegResult, FfmpegRunner } from "./tts/audio-post";
import type { FetchLike, FetchResponseLike } from "./tts/deepseek";

describe("processQueuedJob", () => {
  it("marks a claimed job as completed and refreshes updatedAt", async () => {
    const result = await processQueuedJob({
      id: "job-1",
      ownerId: "user-1",
      kind: "generate_program",
      status: "running",
      payload: { mode: "interactive" },
      createdAt: "2026-05-17T00:00:00.000Z",
      updatedAt: "2026-05-17T00:00:00.000Z"
    });

    expect(result).toMatchObject({
      id: "job-1",
      status: "completed",
      payload: { mode: "interactive" }
    });
    expect(result.updatedAt).not.toBe("2026-05-17T00:00:00.000Z");
    expect(result.updatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it("resolves the default sqlite path at the repo root", () => {
    expect(defaultDbPath).toBe(
      fileURLToPath(new URL("../../../obsidian-radio.sqlite", import.meta.url))
    );
  });

  it("marks a claimed job as failed and refreshes updatedAt", async () => {
    const result = await processFailedJob({
      id: "job-failed",
      ownerId: "user-1",
      kind: "generate_program",
      status: "running",
      payload: { mode: "interactive" },
      createdAt: "2026-05-17T00:00:00.000Z",
      updatedAt: "2026-05-17T00:00:00.000Z"
    });

    expect(result).toMatchObject({
      id: "job-failed",
      status: "failed"
    });
    expect(result.updatedAt).not.toBe("2026-05-17T00:00:00.000Z");
  });
});

describe("runWorkerLoop", () => {
  it("returns null when there is no queued job", async () => {
    const result = await runWorkerLoop(
      async () => null,
      async (job) => job
    );

    expect(result).toBeNull();
  });

  it("processes the next claimed job and persists the completed result", async () => {
    const persisted: Array<Awaited<ReturnType<typeof processQueuedJob>>> = [];
    const result = await runWorkerLoop(
      async () => ({
        id: "job-2",
        ownerId: "user-1",
        kind: "generate_program",
        status: "running",
        payload: { mode: "daily" },
        createdAt: "2026-05-17T00:00:00.000Z",
        updatedAt: "2026-05-17T00:00:00.000Z"
      }),
      async (job) => {
        persisted.push(job);
        return job;
      }
    );

    expect(result).toMatchObject({
      id: "job-2",
      status: "completed",
      payload: { mode: "daily" }
    });
    expect(persisted).toHaveLength(1);
    expect(persisted[0]).toMatchObject({
      id: "job-2",
      status: "completed"
    });
  });

  it("does not persist anything when there is no claimed job", async () => {
    let persisted = false;
    await runWorkerLoop(
      async () => null,
      async (job) => {
        persisted = true;
        return job;
      }
    );

    expect(persisted).toBe(false);
  });
});

describe("runGenerationCycle", () => {
  it("commits each batch outcome independently and continues after a failure", async () => {
    const db = createInMemoryDb();
    const repo = createRepositories(db);
    try {
      const inputs = ["甲", "乙", "丙"].map((title) => ({
        ownerId: "listener", mode: "interactive" as const, title, summary: "", status: "queued" as const,
        audioUrl: null,
        payload: { mode: "interactive", theme: title, uploads: [{ filename: title + ".md", content: "# " + title + "\n\n正文" + title }] }
      }));
      await repo.generations.queueMany(inputs);
      for (let i = 0; i < 3; i++) {
        const cycle = runGenerationCycle(repo, "listener", {
          synthesizeProgramAudio: async ({ scriptText, programId }) => {
            if (i === 1) throw new Error("simulated outage");
            expect(scriptText).toContain("正文");
            return { audioUrl: "/media/audio/" + programId + ".mp3" };
          }
        });
        if (i === 1) await expect(cycle).rejects.toThrow("simulated outage");
        else await cycle;
      }
      expect(await repo.jobs.statusCounts("listener")).toMatchObject({ completed: 2, failed: 1, running: 0 });
      const results = await repo.programs.listByOwner("listener");
      expect(results.map((item) => item.status).sort()).toEqual(["failed", "ready", "ready"]);
      for (const item of results.filter((entry) => entry.status === "ready")) {
        expect(item.transcript?.fullScript).toContain("正文" + item.title);
      }
    } finally {
      db.close();
    }
  });

  it("uses structured narration by default and preserves exact source block mapping", async () => {
    const db = createInMemoryDb();
    const repositories = createRepositories(db);
    const synthesizeProgramAudio = vi.fn().mockResolvedValue({
      audioUrl: "/media/audio/structured.mp3"
    });
    const sourceContent = [
      "# Model memo",
      "",
      "| Model | Price | Context |",
      "| --- | ---: | ---: |",
      "| Alpha | 1 | 8 |",
      "| Beta | 3 | 16 |",
      "| Gamma | 9 | 32 |",
      "",
      "- workflow integration",
      "- user trust",
      "- audit logs",
      "- pricing",
      "- deployment",
      "- reliability",
      "",
      "> The author says reliability matters more than peak scores.",
      "",
      "```sh",
      "docker compose up -d",
      "```",
      "",
      "[configuration guide](https://example.com/config)"
    ].join("\n");

    try {
      const queued = await repositories.generations.queue({
        ownerId: "user-1",
        mode: "interactive",
        title: "Interactive program: model memo",
        summary: "Program queued for generation.",
        status: "queued",
        audioUrl: null,
        payload: {
          mode: "interactive",
          theme: "Model memo",
          uploads: [
            {
              id: "upload-structured",
              filename: "model-memo.md",
              contentType: "text/markdown",
              content: sourceContent,
              sizeBytes: sourceContent.length,
              createdAt: "2026-06-14T00:00:00.000Z"
            }
          ]
        }
      });

      await runGenerationCycle(repositories, "user-1", {
        synthesizeProgramAudio
      });

      const program = await repositories.programs.findById("user-1", queued.program.id);
      const script = program?.transcript?.fullScript ?? "";
      const tableSegment = program?.transcript?.segments.find((segment) =>
        segment.sourceText.includes("| Model | Price | Context |")
      );
      const quoteSegment = program?.transcript?.segments.find((segment) =>
        segment.spokenText.includes("原文引用")
      );

      expect(script).toContain("这张表");
      expect(script).not.toContain("| --- |");
      expect(script).not.toContain("docker compose up -d");
      expect(script).not.toContain("https://example.com");
      expect(tableSegment).toMatchObject({
        strategy: "summarize",
        sourceBlockIds: [expect.stringMatching(/^block-/)]
      });
      expect(quoteSegment).toMatchObject({
        strategy: "retain",
        sourceText: expect.stringContaining("The author says reliability matters")
      });
      expect(
        program?.transcript?.segments.every(
          (segment) => (segment.sourceBlockIds?.length ?? 0) > 0
        )
      ).toBe(true);
    } finally {
      db.close();
    }
  });

  it("can fall back to the legacy broadcast composer through the narration mode setting", async () => {
    const db = createInMemoryDb();
    const repositories = createRepositories(db);
    const synthesizeProgramAudio = vi.fn().mockResolvedValue({
      audioUrl: "/media/audio/legacy.mp3"
    });
    const previousMode = process.env.OBSIDIAN_RADIO_NARRATION_MODE;
    process.env.OBSIDIAN_RADIO_NARRATION_MODE = "legacy";

    try {
      await repositories.generations.queue({
        ownerId: "user-1",
        mode: "interactive",
        title: "Interactive program: legacy table",
        summary: "Program queued for generation.",
        status: "queued",
        audioUrl: null,
        payload: {
          mode: "interactive",
          theme: "Legacy table",
          uploads: [
            {
              id: "upload-legacy",
              filename: "legacy-table.md",
              contentType: "text/markdown",
              content: [
                "# Legacy table",
                "",
                "| Model | Price |",
                "| --- | ---: |",
                "| Alpha | 1 |"
              ].join("\n")
            }
          ]
        }
      });

      await runGenerationCycle(repositories, "user-1", {
        synthesizeProgramAudio
      });

      expect(synthesizeProgramAudio).toHaveBeenCalledWith(
        expect.objectContaining({
          scriptText: expect.stringContaining("| Model | Price |")
        })
      );
      expect(synthesizeProgramAudio).toHaveBeenCalledWith(
        expect.not.objectContaining({
          scriptText: expect.stringContaining("这张表比较了")
        })
      );
    } finally {
      if (previousMode === undefined) {
        delete process.env.OBSIDIAN_RADIO_NARRATION_MODE;
      } else {
        process.env.OBSIDIAN_RADIO_NARRATION_MODE = previousMode;
      }
      db.close();
    }
  });

  it("claims a queued generation job, synthesizes audio, stores transcript metadata, and completes the job", async () => {
    const db = createInMemoryDb();
    const repositories = createRepositories(db);
    const synthesizeProgramAudio = vi.fn().mockResolvedValue({
      audioUrl: "/media/audio/program-1.mp3"
    });
    const sourceContent = "# Project updates\n\nWire the worker generation path.";

    try {
      const queued = await repositories.generations.queue({
        ownerId: "user-1",
        mode: "interactive",
        title: "Interactive program: project updates",
        summary: "Program queued for generation.",
        status: "queued",
        audioUrl: null,
        payload: {
          programId: "ignored-by-queue-helper",
          mode: "interactive",
          mood: "focused",
          theme: "Project updates",
          voice: "zh-CN-XiaoxiaoNeural",
          uploads: [
            {
              id: "upload-1",
              filename: "projects.md",
              contentType: "text/markdown",
              content: sourceContent,
              sizeBytes: 32,
              createdAt: "2026-05-23T09:00:00.000Z"
            }
          ]
        }
      });

      const completed = await runGenerationCycle(repositories, "user-1", {
        synthesizeProgramAudio
      });
      const programs = await repositories.programs.listByOwner("user-1");
      const queuedJobs = await repositories.jobs.listQueued("user-1");

      expect(completed).toMatchObject({
        id: queued.job.id,
        status: "completed"
      });
      expect(queuedJobs).toEqual([]);
      expect(programs).toHaveLength(1);
      expect(programs[0]).toMatchObject({
        id: queued.program.id,
        status: "ready",
        audioUrl: "/media/audio/program-1.mp3",
        transcript: {
          fullScript: expect.stringContaining("今天这期，讲《Project updates》。"),
          sourceTitle: "Project updates",
          segments: expect.arrayContaining([
            expect.objectContaining({
              index: 0,
              spokenText: expect.stringContaining("今天这期，讲《Project updates》。"),
              estimatedDurationSeconds: expect.any(Number)
            }),
            expect.objectContaining({
              spokenText: expect.stringContaining("Wire the worker generation path."),
              sourceText: expect.stringContaining("Wire the worker generation path."),
              estimatedDurationSeconds: expect.any(Number)
            })
          ])
        }
      });
      expect(synthesizeProgramAudio).toHaveBeenCalledWith(
        expect.objectContaining({
          programId: queued.program.id,
          title: expect.stringContaining("Project updates"),
          voice: "zh-CN-XiaoxiaoNeural",
          scriptText: expect.stringContaining("Wire the worker generation path."),
          segments: expect.arrayContaining([
            expect.objectContaining({
              text: expect.stringContaining("今天这期，讲《Project updates》。"),
              rate: "-6%",
              pitch: "+0Hz"
            }),
            expect.objectContaining({
              text: expect.stringContaining("Wire the worker generation path."),
              rate: expect.any(String),
              pitch: expect.any(String)
            })
          ])
        })
      );
      expect(programs[0]?.transcript?.fullScript).not.toContain("这里是黑曜石电台");
      expect(programs[0]?.transcript?.fullScript).not.toContain("接下来顺着原文往下推进");
      expect(programs[0]?.transcript?.fullScript).not.toContain("以上就是这期节目的全部内容");
      expect(programs[0]?.summary).toContain("Project updates");
      expect(programs[0]?.summary).toContain("Wire the worker generation path.");
      expect(programs[0]?.transcript?.segments.every((segment) => segment.estimatedDurationSeconds > 0)).toBe(true);
    } finally {
      db.close();
    }
  });

  it("marks the job and program as failed when audio synthesis throws", async () => {
    const db = createInMemoryDb();
    const repositories = createRepositories(db);
    const synthesizeProgramAudio = vi.fn().mockRejectedValue(new Error("NoAudioReceived"));

    try {
      const queued = await repositories.generations.queue({
        ownerId: "user-1",
        mode: "interactive",
        title: "Interactive program: failing synthesis",
        summary: "Program queued for generation.",
        status: "queued",
        audioUrl: null,
        payload: {
          mode: "interactive",
          theme: "Failing synthesis",
          voice: "zh-CN-YunyangNeural",
          uploads: [
            {
              id: "upload-fail",
              filename: "failing.md",
              contentType: "text/markdown",
              content: "# Failing synthesis\n\nThis one should fail during TTS.",
              sizeBytes: 64,
              createdAt: "2026-06-15T00:00:00.000Z"
            }
          ]
        }
      });

      await expect(
        runGenerationCycle(repositories, "user-1", {
          synthesizeProgramAudio
        })
      ).rejects.toThrow("NoAudioReceived");

      const allJobs = await repositories.jobs.listByOwner("user-1");
      const program = await repositories.programs.findById("user-1", queued.program.id);

      expect(allJobs[0]).toMatchObject({
        id: queued.job.id,
        status: "failed"
      });
      expect(program).toMatchObject({
        id: queued.program.id,
        status: "failed",
        audioUrl: null
      });
    } finally {
      db.close();
    }
  });

  it("maps transcript source text from preserved markdown paragraphs instead of repeating the full note", async () => {
    const db = createInMemoryDb();
    const repositories = createRepositories(db);
    const synthesizeProgramAudio = vi.fn().mockResolvedValue({
      audioUrl: "/media/audio/program-2.mp3"
    });
    const sourceContent = [
      "# Release notes",
      "",
      "First source paragraph explains the worker queue.",
      "",
      "Second source paragraph covers voice selection behavior.",
      "",
      "Third source paragraph closes with transcript storage."
    ].join("\n");

    try {
      await repositories.generations.queue({
        ownerId: "user-1",
        mode: "interactive",
        title: "Interactive program: release notes",
        summary: "Program queued for generation.",
        status: "queued",
        audioUrl: null,
        payload: {
          mode: "interactive",
          theme: "Release notes",
          uploads: [
            {
              id: "upload-2",
              filename: "release-notes.md",
              contentType: "text/markdown",
              content: sourceContent,
              sizeBytes: 128,
              createdAt: "2026-05-25T00:00:00.000Z"
            }
          ]
        }
      });

      await runGenerationCycle(repositories, "user-1", {
        synthesizeProgramAudio
      });
      const programs = await repositories.programs.listByOwner("user-1");
      const transcript = programs[0]?.transcript;
      const sourceTexts = transcript?.segments.map((segment) => segment.sourceText) ?? [];

      expect(transcript?.sourceTitle).toBe("Release notes");
      expect(sourceTexts).toEqual(
        expect.arrayContaining([
          "First source paragraph explains the worker queue.",
          "Second source paragraph covers voice selection behavior.",
          "Third source paragraph closes with transcript storage."
        ])
      );
      expect(new Set(sourceTexts).size).toBeGreaterThan(1);
      expect(sourceTexts).not.toContain(
        "Release notes First source paragraph explains the worker queue. Second source paragraph covers voice selection behavior. Third source paragraph closes with transcript storage."
      );
    } finally {
      db.close();
    }
  });

  it("normalizes markdown-heavy source paragraphs into readable plain text while keeping paragraph boundaries", async () => {
    const db = createInMemoryDb();
    const repositories = createRepositories(db);
    const synthesizeProgramAudio = vi.fn().mockResolvedValue({
      audioUrl: "/media/audio/program-3.mp3"
    });
    const sourceContent = [
      "# Markdown heavy",
      "",
      "- [x] Finish **voice** coverage with [notes](https://example.com).",
      "",
      "Paragraph with `inline code`, _emphasis_, and > quoted markers.",
      "",
      "```ts",
      "const hidden = true;",
      "console.log(hidden);",
      "```",
      "",
      "Closing paragraph after the code fence."
    ].join("\n");

    try {
      await repositories.generations.queue({
        ownerId: "user-1",
        mode: "interactive",
        title: "Interactive program: markdown heavy",
        summary: "Program queued for generation.",
        status: "queued",
        audioUrl: null,
        payload: {
          mode: "interactive",
          theme: "Markdown heavy",
          uploads: [
            {
              id: "upload-3",
              filename: "markdown-heavy.md",
              contentType: "text/markdown",
              content: sourceContent,
              sizeBytes: 256,
              createdAt: "2026-05-25T00:00:00.000Z"
            }
          ]
        }
      });

      await runGenerationCycle(repositories, "user-1", {
        synthesizeProgramAudio
      });
      const programs = await repositories.programs.listByOwner("user-1");
      const sourceTexts = programs[0]?.transcript?.segments.map((segment) => segment.sourceText) ?? [];

      expect(sourceTexts).toEqual(
        expect.arrayContaining([
          "Finish voice coverage with notes.",
          "Paragraph with inline code, emphasis, and quoted markers.",
          "Closing paragraph after the code fence."
        ])
      );
      expect(sourceTexts.join("\n")).not.toContain("[notes](https://example.com)");
      expect(sourceTexts.join("\n")).not.toContain("**voice**");
      expect(sourceTexts.join("\n")).not.toContain("```");
      expect(sourceTexts.join("\n")).not.toContain("const hidden = true;");
    } finally {
      db.close();
    }
  });

  it("stores display-clean summaries for markdown-heavy new programs", async () => {
    const db = createInMemoryDb();
    const repositories = createRepositories(db);
    const synthesizeProgramAudio = vi.fn().mockResolvedValue({
      audioUrl: "/media/audio/program-summary-clean.mp3"
    });
    const sourceContent = [
      "---",
      "title: Release summary",
      "tags: [radio]",
      "---",
      "# Release summary",
      "",
      "| Item | Status |",
      "| --- | --- |",
      "| Summary cleanup | shipped |",
      "| Voice picker | shipped |",
      "",
      "![chart](assets/images/release.png)",
      "",
      "Read https://example.com/private/path?token=secret for details.",
      "",
      "```ts",
      "console.log('do not show this');",
      "```",
      "",
      "- first release fact",
      "- second release fact",
      "- third release fact",
      "- fourth release fact",
      "- fifth release fact",
      "- sixth release fact",
      "",
      "The default voice remains zh-CN-YunyangNeural."
    ].join("\n");

    try {
      await repositories.generations.queue({
        ownerId: "user-1",
        mode: "interactive",
        title: "Interactive program: release summary",
        summary: "Program queued for generation.",
        status: "queued",
        audioUrl: null,
        payload: {
          mode: "interactive",
          theme: "Release summary",
          uploads: [
            {
              id: "upload-summary-clean",
              filename: "release-summary.md",
              contentType: "text/markdown",
              content: sourceContent,
              sizeBytes: sourceContent.length,
              createdAt: "2026-06-14T00:00:00.000Z"
            }
          ]
        }
      });

      await runGenerationCycle(repositories, "user-1", {
        synthesizeProgramAudio
      });
      const programs = await repositories.programs.listByOwner("user-1");
      const summary = programs[0]?.summary ?? "";

      expect(summary).toContain("Release summary");
      expect(summary).toContain("The default voice remains zh-CN-YunyangNeural.");
      expect(summary).not.toContain("---");
      expect(summary).not.toContain("| Item |");
      expect(summary).not.toContain("https://example.com");
      expect(summary).not.toContain("assets/images/release.png");
      expect(summary).not.toContain("console.log");
      expect(summary).not.toContain("sixth release fact");
      expect(programs[0]?.transcript?.fullScript).not.toContain("https://example.com");
    } finally {
      db.close();
    }
  });

  it("segments source paragraphs across CRLF blank lines instead of collapsing the whole note", async () => {
    const db = createInMemoryDb();
    const repositories = createRepositories(db);
    const synthesizeProgramAudio = vi.fn().mockResolvedValue({
      audioUrl: "/media/audio/program-4.mp3"
    });
    const sourceContent = [
      "# Windows note",
      "",
      "First CRLF paragraph about the worker queue.",
      "",
      "Second CRLF paragraph about saved voices.",
      "",
      "Third CRLF paragraph about transcript persistence."
    ].join("\r\n");

    try {
      await repositories.generations.queue({
        ownerId: "user-1",
        mode: "interactive",
        title: "Interactive program: windows note",
        summary: "Program queued for generation.",
        status: "queued",
        audioUrl: null,
        payload: {
          mode: "interactive",
          theme: "Windows note",
          uploads: [
            {
              id: "upload-4",
              filename: "windows-note.md",
              contentType: "text/markdown",
              content: sourceContent,
              sizeBytes: 192,
              createdAt: "2026-05-25T00:00:00.000Z"
            }
          ]
        }
      });

      await runGenerationCycle(repositories, "user-1", {
        synthesizeProgramAudio
      });
      const programs = await repositories.programs.listByOwner("user-1");
      const sourceTexts = programs[0]?.transcript?.segments.map((segment) => segment.sourceText) ?? [];

      expect(sourceTexts).toEqual(
        expect.arrayContaining([
          "First CRLF paragraph about the worker queue.",
          "Second CRLF paragraph about saved voices.",
          "Third CRLF paragraph about transcript persistence."
        ])
      );
      expect(new Set(sourceTexts).size).toBeGreaterThan(1);
      expect(sourceTexts).not.toContain(
        "Windows note First CRLF paragraph about the worker queue. Second CRLF paragraph about saved voices. Third CRLF paragraph about transcript persistence."
      );
    } finally {
      db.close();
    }
  });
});

describe("createDailyGenerationPayload", () => {
  it("returns a daily payload with an ISO trigger timestamp", () => {
    const payload = createDailyGenerationPayload();

    expect(payload.mode).toBe("daily");
    expect(payload.triggeredAt).toMatch(
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
    );
  });
});

describe("daily scheduler", () => {
  it("matches the configured minute and hour in the configured time zone", () => {
    expect(
      shouldRunDailyScheduleAt("0 7 * * *", new Date("2026-05-29T23:00:00.000Z"), "Asia/Shanghai")
    ).toBe(true);
    expect(
      shouldRunDailyScheduleAt("0 7 * * *", new Date("2026-05-29T23:01:00.000Z"), "Asia/Shanghai")
    ).toBe(false);
    expect(
      shouldRunDailyScheduleAt("30 6 * * *", new Date("2026-05-29T22:30:00.000Z"), "Asia/Shanghai")
    ).toBe(true);
  });

  it("queues one daily episode from vault content when due and no daily program exists yet", async () => {
    const db = createInMemoryDb();
    const repositories = createRepositories(db);
    const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const vaultRoot = mkdtempSync(join(tmpdir(), "obsidian-radio-daily-"));

    try {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-05-29T23:00:00.000Z"));

      mkdirSync(join(vaultRoot, "AI Notes"), { recursive: true });
      writeFileSync(
        join(vaultRoot, "AI Notes", "daily-target.md"),
        `# 每日节目主题\n\n#radio\n\n这是一篇足够长的中文笔记，用来验证每日调度能够自动选择真实 vault 里的内容并排队生成节目。${LONG_NOTE_BODY}`
      );

      await repositories.settings.put({
        ownerId: "user-1",
        eligibleFolders: ["AI Notes"],
        preferUnheardNotes: true,
        defaultMode: "daily",
        defaultVoice: "zh-CN-YunyangNeural"
      });

      repositories.preferences.put("user-1", "editor", { voiceProvider:"edge", voiceFolders:["AI Notes"], editFolders:[] });
      const result = await queueDailyGenerationIfNeeded({
        repositories,
        ownerId: "user-1",
        vaultRoot,
        cronExpression: "0 7 * * *",
        timeZone: "Asia/Shanghai",
        now: new Date("2026-05-29T23:00:00.000Z")
      });

      const programs = await repositories.programs.listByOwner("user-1");
      const queuedJobs = await repositories.jobs.listQueued("user-1");

      expect(result.status).toBe("queued");
      expect(programs).toHaveLength(1);
      expect(programs[0]).toMatchObject({
        mode: "daily",
        status: "queued"
      });
      expect(queuedJobs).toHaveLength(1);
      expect(queuedJobs[0]).toMatchObject({
        status: "queued",
        payload: expect.objectContaining({
          mode: "daily",
          voice: "zh-CN-YunyangNeural",
          uploads: expect.arrayContaining([
            expect.objectContaining({
              filename: "AI Notes/daily-target.md"
            })
          ])
        })
      });
    } finally {
      vi.useRealTimers();
      rmSync(vaultRoot, { recursive: true, force: true });
      db.close();
    }
  });

  it("never reads a previously authorized folder after scope is narrowed", async () => {
    const db = createInMemoryDb();
    const repositories = createRepositories(db);
    const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const vaultRoot = mkdtempSync(join(tmpdir(), "obsidian-radio-daily-history-"));

    try {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-06-17T23:00:00.000Z"));

      mkdirSync(join(vaultRoot, "Current"), { recursive: true });
      mkdirSync(join(vaultRoot, "Archive"), { recursive: true });
      writeFileSync(
        join(vaultRoot, "Current", "used-current.md"),
        `# 当前目录旧节目\n\n#radio\n\n这是一篇已经生成过的当前目录笔记，用来验证当前目录耗尽之后不会直接跳过每日生成。${LONG_NOTE_BODY}`
      );
      writeFileSync(
        join(vaultRoot, "Archive", "fresh-archive.md"),
        `# 历史目录新节目\n\n#radio\n\n这是一篇历史目录里还没有生成过的中文笔记，用来验证每日生成会回退到曾经加入过的目录。${LONG_NOTE_BODY}`
      );

      await repositories.settings.put({
        ownerId: "user-1",
        eligibleFolders: ["Archive"],
        preferUnheardNotes: true,
        defaultMode: "daily",
        defaultVoice: "zh-CN-YunyangNeural"
      });
      await repositories.settings.put({
        ownerId: "user-1",
        eligibleFolders: ["Current"],
        preferUnheardNotes: true,
        defaultMode: "daily",
        defaultVoice: "zh-CN-YunyangNeural"
      });
      await repositories.jobs.enqueue({
        ownerId: "user-1",
        kind: "generate_program",
        payload: {
          mode: "daily",
          uploads: [
            {
              id: "vault:Current/used-current.md",
              filename: "Current/used-current.md"
            }
          ]
        }
      });

      const result = await queueDailyGenerationIfNeeded({
        repositories,
        ownerId: "user-1",
        vaultRoot,
        cronExpression: "0 7 * * *",
        timeZone: "Asia/Shanghai",
        now: new Date("2026-06-18T23:00:00.000Z")
      });
      expect(result).toEqual({ status: "skipped", reason: "no-vault-notes" });
      expect(await repositories.jobs.listQueued("user-1")).toHaveLength(1);
    } finally {
      vi.useRealTimers();
      rmSync(vaultRoot, { recursive: true, force: true });
      db.close();
    }
  });

  it("pauses instead of replaying used notes when exhausted", async () => {
    const db = createInMemoryDb();
    const repositories = createRepositories(db);
    const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const vaultRoot = mkdtempSync(join(tmpdir(), "obsidian-radio-daily-reuse-"));

    try {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-06-17T23:00:00.000Z"));

      mkdirSync(join(vaultRoot, "Current"), { recursive: true });
      mkdirSync(join(vaultRoot, "Archive"), { recursive: true });
      writeFileSync(
        join(vaultRoot, "Current", "used-current.md"),
        `# 当前目录可复用节目\n\n#radio\n\n这是一篇当前目录里已经生成过的中文笔记，用来验证所有目录都耗尽之后才允许复用旧内容。${LONG_NOTE_BODY}`
      );
      writeFileSync(
        join(vaultRoot, "Archive", "used-archive.md"),
        `# 历史目录可复用节目\n\n#radio\n\n这是一篇历史目录里也已经生成过的中文笔记，用来验证复用发生在全部未听内容耗尽之后。${LONG_NOTE_BODY}`
      );

      await repositories.settings.put({
        ownerId: "user-1",
        eligibleFolders: ["Archive"],
        preferUnheardNotes: true,
        defaultMode: "daily",
        defaultVoice: "zh-CN-YunyangNeural"
      });
      await repositories.settings.put({
        ownerId: "user-1",
        eligibleFolders: ["Current"],
        preferUnheardNotes: true,
        defaultMode: "daily",
        defaultVoice: "zh-CN-YunyangNeural"
      });
      await repositories.jobs.enqueue({
        ownerId: "user-1",
        kind: "generate_program",
        payload: {
          mode: "daily",
          uploads: [
            {
              id: "vault:Current/used-current.md",
              filename: "Current/used-current.md"
            },
            {
              id: "vault:Archive/used-archive.md",
              filename: "Archive/used-archive.md"
            }
          ]
        }
      });

      const result = await queueDailyGenerationIfNeeded({
        repositories,
        ownerId: "user-1",
        vaultRoot,
        cronExpression: "0 7 * * *",
        timeZone: "Asia/Shanghai",
        now: new Date("2026-06-18T23:00:00.000Z")
      });
      expect(result).toEqual({ status: "skipped", reason: "no-vault-notes" });
      expect(await repositories.jobs.listQueued("user-1")).toHaveLength(1);
    } finally {
      vi.useRealTimers();
      rmSync(vaultRoot, { recursive: true, force: true });
      db.close();
    }
  });

  it("does not queue a second daily episode on the same day", async () => {
    const db = createInMemoryDb();
    const repositories = createRepositories(db);

    try {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-05-29T23:00:00.000Z"));

      await repositories.generations.queue({
        ownerId: "user-1",
        mode: "daily",
        title: "今日节目：existing",
        summary: "already queued",
        status: "queued",
        audioUrl: null,
        payload: {
          mode: "daily",
          triggeredAt: "2026-05-30T07:00:00.000+08:00",
          voice: "zh-CN-YunyangNeural"
        }
      });

      const result = await queueDailyGenerationIfNeeded({
        repositories,
        ownerId: "user-1",
        vaultRoot: "unused",
        cronExpression: "0 7 * * *",
        timeZone: "Asia/Shanghai",
        now: new Date("2026-05-29T23:00:30.000Z")
      });

      expect(result).toEqual({ status: "skipped", reason: "already-generated-today" });
    } finally {
      vi.useRealTimers();
      db.close();
    }
  });
});

describe("deepseek tts synthesizer", () => {
  const makeSpeaker = (): { fetchImpl: FetchLike; calls: string[] } => {
    const calls: string[] = [];
    const fetchImpl: FetchLike = async (_url, init) => {
      calls.push(init.body);

      const response: FetchResponseLike = {
        ok: true,
        status: 200,
        arrayBuffer: async () => new Uint8Array(4_800).buffer
      };

      return response;
    };

    return { fetchImpl, calls };
  };

  const okRunner = (): { runner: FfmpegRunner; args: string[][] } => {
    const args: string[][] = [];
    const runner: FfmpegRunner = async (incoming) => {
      args.push([...incoming]);

      const result: FfmpegResult = { code: 0, stdout: "", stderr: "" };

      return result;
    };

    return { runner, args };
  };

  it.each([
    { voice: undefined, expected: "tide" },
    { voice: "stella", expected: "stella" },
    { voice: "zh-CN-YunyangNeural", expected: "tide" }
  ])("sends batched PCM through ffmpeg using $expected for request $voice", async ({ voice, expected }) => {
    const { mkdtempSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const storageRoot = mkdtempSync(join(tmpdir(), "obsidian-radio-deepseek-"));

    try {
      const { fetchImpl, calls } = makeSpeaker();
      const { runner, args } = okRunner();
      const synthesize = createDeepSeekSynthesizer({
        env: {
          TTS_PROVIDER: "deepseek",
          DEEPSEEK_API_KEY: "test-key",
          DEEPSEEK_TTS_VOICE: "tide"
        },
        storageRoot,
        fetchImpl,
        ffmpegRunner: runner,
        logger: () => undefined
      });

      const result = await synthesize({
        programId: "program-1",
        title: "标题",
        summary: "摘要",
        scriptText: "第一段。\n\n第二段。",
        voice,
        segments: [{ text: "第一段。" }, { text: "第二段。" }]
      });

      expect(result.audioUrl).toBe("/media/audio/program-1.mp3");
      expect(result.fallback).toContain("响度复测失败");
      expect(calls).toHaveLength(1);
      expect(JSON.parse(calls[0] as string)).toMatchObject({
        voice_id: expected,
        format: "pcm"
      });
      // pass1 分析 → pass2 编码 → 成品复测
      expect(args).toHaveLength(3);
      expect(args[0]).toContain("-f");
      expect(args[0]).toContain("s16le");
      expect(args.join(" ")).toContain("libmp3lame");
    } finally {
      rmSync(storageRoot, { recursive: true, force: true });
    }
  });

  it.each([undefined, "story"] as const)("rejects mixed WAV and raw sample rates before encoding (%s)",async direction=>{
    const wav=Buffer.alloc(48);
    wav.write("RIFF");wav.writeUInt32LE(40,4);wav.write("WAVEfmt ",8);
    wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);
    wav.writeUInt32LE(16000,24);wav.writeUInt32LE(32000,28);
    wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);
    wav.write("data",36);wav.writeUInt32LE(4,40);
    const {runner,args}=okRunner();
    let calls=0;
    const synthesize=createDeepSeekSynthesizer({
      env:{TTS_PROVIDER:"deepseek",DEEPSEEK_API_KEY:"fixture"},
      ffmpegRunner:runner, logger:()=>undefined,
      fetchImpl:async()=>({ok:true,status:200,arrayBuffer:async()=>new Uint8Array(calls++ ? Buffer.alloc(12) : wav).buffer})
    });
    const scriptText="开头。"+"吹风。".repeat(4200)+"结尾。";
    await expect(synthesize({programId:"fixture",title:"",summary:"",direction,scriptText,
      segments:[{text:scriptText}]})).rejects.toThrow("分段采样率不一致");
    expect(args).toHaveLength(0);
  });

  it("splits long scripts into multiple DeepSeek batches", async () => {
    const { mkdtempSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const storageRoot = mkdtempSync(join(tmpdir(), "obsidian-radio-deepseek-batches-"));

    try {
      const { fetchImpl, calls } = makeSpeaker();
      const { runner } = okRunner();
      const synthesize = createDeepSeekSynthesizer({
        env: { TTS_PROVIDER: "deepseek", DEEPSEEK_API_KEY: "test-key" },
        storageRoot,
        fetchImpl,
        ffmpegRunner: runner,
        logger: () => undefined
      });

      // 每次 6000 汉字 = 12000 计费字符，必须拆成两批
      const segment = { text: "汉".repeat(6_000) };
      await synthesize({
        programId: "program-2",
        title: "标题",
        summary: "摘要",
        scriptText: "",
        segments: [segment]
      });

      expect(calls).toHaveLength(2);
    } finally {
      rmSync(storageRoot, { recursive: true, force: true });
    }
  });

  it("surfaces the failing batch index and keeps the key out of the message", async () => {
    const { mkdtempSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const storageRoot = mkdtempSync(join(tmpdir(), "obsidian-radio-deepseek-fail-"));

    try {
      const fetchImpl: FetchLike = async () => ({
        ok: false,
        status: 503,
        arrayBuffer: async () => new ArrayBuffer(0),
        text: async () => "service unavailable"
      });
      const synthesize = createDeepSeekSynthesizer({
        env: { TTS_PROVIDER: "deepseek", DEEPSEEK_API_KEY: "sk-secret-key" },
        storageRoot,
        fetchImpl,
        ffmpegRunner: okRunner().runner,
        logger: () => undefined
      });

      const error = await synthesize({
        programId: "program-3",
        title: "标题",
        summary: "摘要",
        scriptText: "",
        segments: [{ text: "会失败的文本。" }]
      }).catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(Error);
      const message = (error as Error).message;

      expect(message).toContain("第 1/1 批失败");
      expect(message).toContain("HTTP 503");
      expect(message).not.toContain("sk-secret-key");
    } finally {
      rmSync(storageRoot, { recursive: true, force: true });
    }
  });

  it("fails fast with a readable reason when DEEPSEEK_API_KEY is missing", async () => {
    const synthesize = createDeepSeekSynthesizer({
      env: { TTS_PROVIDER: "deepseek" },
      storageRoot: "/tmp/unused-storage",
      fetchImpl: makeSpeaker().fetchImpl,
      ffmpegRunner: okRunner().runner,
      logger: () => undefined
    });

    await expect(
      synthesize({
        programId: "program-4",
        title: "标题",
        summary: "摘要",
        scriptText: "",
        segments: [{ text: "文本。" }]
      })
    ).rejects.toThrow(/DEEPSEEK_API_KEY/);
  });

  it("routes to the deepseek synthesizer only when TTS_PROVIDER=deepseek", async () => {
    const deepseek = createConfiguredSynthesizer({
      env: { TTS_PROVIDER: "deepseek" },
      storageRoot: "/tmp/unused-storage",
      fetchImpl: makeSpeaker().fetchImpl,
      ffmpegRunner: okRunner().runner,
      logger: () => undefined
    });

    // 未配 key → 只在 deepseek 分支才会抛这个错，可据此断言路由
    await expect(
      deepseek({
        programId: "program-5",
        title: "标题",
        summary: "摘要",
        scriptText: "",
        segments: [{ text: "文本。" }]
      })
    ).rejects.toThrow(/DEEPSEEK_API_KEY/);

    const edge = createConfiguredSynthesizer({
      env: { TTS_PROVIDER: "edge" },
      storageRoot: "/tmp/unused-storage"
    });

    expect(edge).toBeTypeOf("function");
  });
});
