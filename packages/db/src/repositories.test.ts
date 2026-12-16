import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { createDatabaseClient } from "./client";
import { createInMemoryDb, createRepositories } from "./repositories";

describe("repositories", () => {
  it("rolls back every job and episode if the second snapshot cannot be encoded", async () => {
    const db = createInMemoryDb();
    const repo = createRepositories(db);
    try {
      const input = {
        ownerId: "user", mode: "interactive" as const, title: "batch", status: "queued" as const,
        summary: "test", audioUrl: null, payload: {}
      };
      await expect(repo.generations.queueMany([input, { ...input, payload: { invalid: 1n } }])).rejects.toThrow();
      expect(await repo.programs.listByOwner("user")).toEqual([]);
      expect(await repo.jobs.listByOwner("user")).toEqual([]);
    } finally {
      db.close();
    }
  });

  it("stores v2 studio source, material, script, and audio rendition records independently", async () => {
    const db = createInMemoryDb();
    const repo = createRepositories(db);

    try {
      const sourceItem = await repo.sourceItems.create({
        ownerId: "user-1",
        sourceType: "manual_paste",
        title: "AI 投资观察",
        sourceUri: null,
        rawContent: "# AI 投资观察\n\n| 公司 | 融资 |\n| --- | --- |\n| A | 10 亿 |\n\n总结：资本正在向确定性场景集中。",
        contentType: "text/markdown",
        language: "zh-CN",
        metadata: { origin: "studio-test" }
      });
      const materialDraft = await repo.materialDrafts.create({
        ownerId: "user-1",
        title: sourceItem.title,
        status: "ready_for_script",
        sourceItemIds: [sourceItem.id],
        blocks: [
          {
            id: "block-0",
            type: "paragraph",
            text: "资本正在向确定性场景集中。",
            sourceItemId: sourceItem.id,
            sourceBlockId: "source-block-0",
            strategy: "retain",
            locked: false
          }
        ],
        editorNotes: "保留核心判断。"
      });
      const scriptDraft = await repo.scriptDrafts.create({
        ownerId: "user-1",
        materialDraftId: materialDraft.id,
        scriptType: "single_narration",
        version: 1,
        status: "approved",
        fullScript: "今天这期，讲《AI 投资观察》。资本正在向确定性场景集中。",
        segments: [
          {
            id: "segment-0",
            speaker: "host",
            text: "今天这期，讲《AI 投资观察》。",
            sourceBlockIds: ["block-0"],
            strategy: "retain"
          }
        ],
        styleProfile: { mode: "single_narration", tone: "calm" },
        createdBy: "rule_based"
      });
      const audioRendition = await repo.audioRenditions.create({
        ownerId: "user-1",
        episodeId: null,
        scriptDraftId: scriptDraft.id,
        provider: "edge_tts",
        voiceId: "zh-CN-YunyangNeural",
        voiceProfileId: null,
        request: { rate: "+0%", pitch: "+0Hz" },
        audioUrl: null,
        durationSeconds: null,
        status: "script_ready",
        errorMessage: null
      });
      const snapshot = await repo.v2Studio.findLatest("user-1");

      expect(sourceItem).toMatchObject({
        sourceType: "manual_paste",
        title: "AI 投资观察",
        contentType: "text/markdown"
      });
      expect(materialDraft).toMatchObject({
        sourceItemIds: [sourceItem.id],
        status: "ready_for_script"
      });
      expect(scriptDraft).toMatchObject({
        materialDraftId: materialDraft.id,
        scriptType: "single_narration",
        fullScript: expect.stringContaining("AI 投资观察")
      });
      expect(audioRendition).toMatchObject({
        scriptDraftId: scriptDraft.id,
        provider: "edge_tts",
        status: "script_ready"
      });
      expect(snapshot).toMatchObject({
        sourceItem: { id: sourceItem.id },
        materialDraft: { id: materialDraft.id },
        scriptDraft: { id: scriptDraft.id },
        audioRendition: { id: audioRendition.id }
      });
    } finally {
      db.close();
    }
  });

  it("stores transcript metadata on programs", async () => {
    const db = createInMemoryDb();
    const repo = createRepositories(db);

    try {
      const transcript = {
        fullScript: "Full script text",
        sourceTitle: "Source note",
        segments: [
          {
            index: 0,
            spokenText: "Segment A",
            sourceText: "Source A",
            estimatedDurationSeconds: 12,
            sourceBlockIds: ["block-0"],
            strategy: "retain" as const
          }
        ]
      };

      const created = await repo.programs.create({
        ownerId: "user-1",
        mode: "interactive",
        title: "Voice test",
        summary: "Summary",
        status: "queued",
        audioUrl: null,
        transcript
      });
      const updated = await repo.programs.update({
        id: created.id,
        status: "ready",
        audioUrl: "https://cdn.example.com/program.mp3",
        transcript: {
          ...transcript,
          segments: [
            ...transcript.segments,
            {
              index: 1,
              spokenText: "Segment B",
              sourceText: "Source B",
              estimatedDurationSeconds: 10,
              sourceBlockIds: ["block-1", "block-2"],
              strategy: "summarize" as const
            }
          ]
        }
      });
      const queued = await repo.generations.queue({
        ownerId: "user-1",
        mode: "interactive",
        title: "Queued transcript",
        summary: "Queued summary",
        status: "queued",
        audioUrl: null,
        transcript,
        payload: {
          mode: "interactive"
        }
      });
      const programs = await repo.programs.listByOwner("user-1");

      expect(created.transcript?.segments[0]?.spokenText).toBe("Segment A");
      expect(created.transcript?.segments[0]?.sourceBlockIds).toEqual(["block-0"]);
      expect(updated.transcript?.segments).toHaveLength(2);
      expect(updated.transcript?.segments[1]).toMatchObject({
        sourceBlockIds: ["block-1", "block-2"],
        strategy: "summarize"
      });
      expect(queued.program.transcript).toEqual(transcript);
      expect(programs).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: created.id,
            transcript: expect.objectContaining({
              fullScript: "Full script text"
            })
          }),
          expect.objectContaining({
            id: queued.program.id,
            transcript: expect.objectContaining({
              sourceTitle: "Source note"
            })
          })
        ])
      );
    } finally {
      db.close();
    }
  });

  it("keeps transcript optional for program creation and generation queueing", async () => {
    const db = createInMemoryDb();
    const repo = createRepositories(db);

    try {
      const created = await repo.programs.create({
        ownerId: "user-1",
        mode: "daily",
        title: "No transcript yet",
        summary: "Queued without transcript",
        status: "queued",
        audioUrl: null
      });
      const queued = await repo.generations.queue({
        ownerId: "user-1",
        mode: "interactive",
        title: "Queue without transcript",
        summary: "Still compatible",
        status: "queued",
        audioUrl: null,
        payload: {
          mode: "interactive"
        }
      });

      expect(created.transcript).toBeNull();
      expect(queued.program.transcript).toBeNull();
    } finally {
      db.close();
    }
  });

  it("queues a generation request transactionally with a linked program and durable payload", async () => {
    const db = createInMemoryDb();
    const repo = createRepositories(db);

    try {
      const note = await repo.notes.upsert({
        ownerId: "user-1",
        sourceId: "source-1",
        title: "Daily Review",
        sourcePath: "/Inbox/Daily Review.md",
        contentHash: "hash-1",
        rawMarkdown: "# Daily Review",
        plainText: "Daily Review",
        tags: ["review"],
        estimatedListenMinutes: 12,
        eligibleForRadio: true
      });
      const queued = await repo.generations.queue({
        ownerId: "user-1",
        mode: "interactive",
        title: "Interactive: projects",
        summary: "Generation queued.",
        status: "queued",
        audioUrl: null,
        payload: {
          noteId: note.id,
          mode: "interactive",
          mood: "focused",
          settings: {
            eligibleFolders: ["Projects"],
            preferUnheardNotes: true,
            defaultMode: "daily"
          },
          uploads: [
            {
              id: "upload-1",
              filename: "projects.md",
              contentType: "text/markdown",
              content: "# Projects",
              sizeBytes: 10,
              createdAt: "2026-05-17T15:00:00.000Z"
            }
          ]
        }
      });
      const program = queued.program;
      const job = queued.job;
      const programs = await repo.programs.listByOwner("user-1");
      const queuedJobs = await repo.jobs.listQueued("user-1");
      const allJobs = await repo.jobs.listByOwner("user-1");

      expect(note).toMatchObject({
        ownerId: "user-1",
        sourceId: "source-1",
        title: "Daily Review",
        sourcePath: "/Inbox/Daily Review.md",
        contentHash: "hash-1",
        rawMarkdown: "# Daily Review",
        plainText: "Daily Review",
        tags: ["review"],
        estimatedListenMinutes: 12,
        eligibleForRadio: true
      });
      expect(program).toMatchObject({
        ownerId: "user-1",
        mode: "interactive",
        title: "Interactive: projects",
        summary: "Generation queued.",
        status: "queued",
        audioUrl: null,
        transcript: null
      });
      expect(program.createdAt).toBeTruthy();
      expect(program.updatedAt).toBe(program.createdAt);
      expect(job).toMatchObject({
        ownerId: "user-1",
        kind: "generate_program",
        status: "queued",
        payload: {
          noteId: note.id,
          programId: program.id,
          mode: "interactive",
          mood: "focused",
          settings: {
            eligibleFolders: ["Projects"],
            preferUnheardNotes: true,
            defaultMode: "daily"
          },
          uploads: [
            expect.objectContaining({
              id: "upload-1",
              filename: "projects.md",
              content: "# Projects"
            })
          ]
        }
      });
      expect(job.createdAt).toBeTruthy();
      expect(job.updatedAt).toBe(job.createdAt);
      expect(programs).toHaveLength(1);
      expect(programs[0]).toMatchObject({
        id: program.id,
        title: "Interactive: projects"
      });
      expect(queuedJobs).toHaveLength(1);
      expect(queuedJobs[0]?.id).toBe(job.id);
      expect(allJobs).toHaveLength(1);
      expect(allJobs[0]?.id).toBe(job.id);
    } finally {
      db.close();
    }
  });

  it("stores settings durably per owner", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "obsidian-radio-db-"));
    const sqlite = new Database(join(tempDir, "settings.sqlite"));
    const repo = createRepositories(createDatabaseClient(sqlite));

    try {
      const initial = await repo.settings.get("user-1");

      expect(initial).toEqual({
        ownerId: "user-1",
        eligibleFolders: [],
        eligibleFolderHistory: [],
        preferUnheardNotes: true,
        defaultMode: "daily",
        defaultVoice: "zh-CN-YunyangNeural"
      });

      const updated = await repo.settings.put({
        ownerId: "user-1",
        eligibleFolders: ["Projects"],
        preferUnheardNotes: false,
        defaultMode: "interactive",
        defaultVoice: "zh-CN-XiaoxiaoNeural"
      });
      const reloaded = await repo.settings.get("user-1");

      expect(updated).toEqual({
        ownerId: "user-1",
        eligibleFolders: ["Projects"],
        eligibleFolderHistory: ["Projects"],
        preferUnheardNotes: false,
        defaultMode: "interactive",
        defaultVoice: "zh-CN-XiaoxiaoNeural"
      });
      expect(reloaded).toEqual(updated);
    } finally {
      sqlite.close();
      rmSync(tempDir, { force: true, recursive: true });
    }
  });

  it("keeps settings writes compatible when default voice is omitted", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "obsidian-radio-db-"));
    const sqlite = new Database(join(tempDir, "settings-compat.sqlite"));
    const repo = createRepositories(createDatabaseClient(sqlite));

    try {
      const inserted = await repo.settings.put({
        ownerId: "user-1",
        eligibleFolders: ["Projects"],
        preferUnheardNotes: true,
        defaultMode: "interactive"
      });
      const updated = await repo.settings.put({
        ownerId: "user-1",
        eligibleFolders: ["Projects", "Inbox"],
        preferUnheardNotes: false,
        defaultMode: "daily"
      });
      const customVoice = await repo.settings.put({
        ownerId: "user-1",
        eligibleFolders: ["Projects"],
        preferUnheardNotes: false,
        defaultMode: "interactive",
        defaultVoice: "zh-CN-XiaoxiaoNeural"
      });
      const preservedVoice = await repo.settings.put({
        ownerId: "user-1",
        eligibleFolders: ["Archive"],
        preferUnheardNotes: true,
        defaultMode: "daily"
      });

      expect(inserted.defaultVoice).toBe("zh-CN-YunyangNeural");
      expect(updated.defaultVoice).toBe("zh-CN-YunyangNeural");
      expect(customVoice.defaultVoice).toBe("zh-CN-XiaoxiaoNeural");
      expect(preservedVoice.defaultVoice).toBe("zh-CN-XiaoxiaoNeural");
    } finally {
      sqlite.close();
      rmSync(tempDir, { force: true, recursive: true });
    }
  });

  it("tracks eligible folder history by most recent settings selection", async () => {
    const db = createInMemoryDb();
    const repo = createRepositories(db);

    try {
      const first = await repo.settings.put({
        ownerId: "user-1",
        eligibleFolders: ["Archive", "Research"],
        preferUnheardNotes: true,
        defaultMode: "daily"
      });
      const second = await repo.settings.put({
        ownerId: "user-1",
        eligibleFolders: ["Inbox"],
        preferUnheardNotes: true,
        defaultMode: "daily"
      });
      const third = await repo.settings.put({
        ownerId: "user-1",
        eligibleFolders: ["Research", "Inbox"],
        preferUnheardNotes: true,
        defaultMode: "daily"
      });

      expect(first.eligibleFolderHistory).toEqual(["Archive", "Research"]);
      expect(second.eligibleFolderHistory).toEqual(["Inbox", "Archive", "Research"]);
      expect(third.eligibleFolderHistory).toEqual(["Research", "Inbox", "Archive"]);
      expect((await repo.settings.get("user-1")).eligibleFolderHistory).toEqual([
        "Research",
        "Inbox",
        "Archive"
      ]);
    } finally {
      db.close();
    }
  });

  it("migrates legacy settings and programs with durable default voice and transcript columns", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "obsidian-radio-db-"));
    const sqlite = new Database(join(tempDir, "legacy.sqlite"));
    sqlite.exec(`
      create table settings (
        owner_id text primary key,
        eligible_folders_json text not null,
        prefer_unheard_notes integer not null,
        default_mode text not null
      );

      create table programs (
        id text primary key,
        owner_id text not null,
        mode text not null,
        title text not null,
        summary text not null,
        status text not null,
        audio_url text,
        created_at text not null,
        updated_at text not null
      );
    `);
    sqlite
      .prepare(`
        insert into settings (owner_id, eligible_folders_json, prefer_unheard_notes, default_mode)
        values (?, ?, ?, ?)
      `)
      .run("user-1", JSON.stringify(["Projects"]), 1, "interactive");
    sqlite
      .prepare(`
        insert into programs (id, owner_id, mode, title, summary, status, audio_url, created_at, updated_at)
        values (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        "program-1",
        "user-1",
        "interactive",
        "Legacy program",
        "Legacy summary",
        "ready",
        "https://cdn.example.com/legacy.mp3",
        "2026-05-24T00:00:00.000Z",
        "2026-05-24T00:00:00.000Z"
      );

    const repo = createRepositories(createDatabaseClient(sqlite));

    try {
      const settingsRow = await repo.settings.get("user-1");
      const program = await repo.programs.findLatestByMode("user-1", "interactive");
      const rawSettings = sqlite
        .prepare("select default_voice as defaultVoice, eligible_folder_history_json as eligibleFolderHistoryJson from settings where owner_id = ?")
        .get("user-1") as { defaultVoice: string; eligibleFolderHistoryJson: string };
      const rawProgram = sqlite
        .prepare("select transcript_json as transcriptJson, archived_at as archivedAt from programs where id = ?")
        .get("program-1") as { transcriptJson: string | null; archivedAt: string | null };

      expect(settingsRow.defaultVoice).toBe("zh-CN-YunyangNeural");
      expect(settingsRow.eligibleFolderHistory).toEqual(["Projects"]);
      expect(rawSettings.defaultVoice).toBe("zh-CN-YunyangNeural");
      expect(JSON.parse(rawSettings.eligibleFolderHistoryJson)).toEqual(["Projects"]);
      expect(program?.transcript).toBeNull();
      expect(program?.archivedAt).toBeNull();
      expect(rawProgram.transcriptJson).toBeNull();
      expect(rawProgram.archivedAt).toBeNull();
    } finally {
      sqlite.close();
      rmSync(tempDir, { force: true, recursive: true });
    }
  });

  it("supports archiving, restoring, and filtering programs", async () => {
    const db = createInMemoryDb();
    const repo = createRepositories(db);

    try {
      const first = await repo.programs.create({
        ownerId: "user-1",
        mode: "interactive",
        title: "Archive me",
        summary: "Archive me summary",
        status: "ready",
        audioUrl: "/media/audio/archive-me.mp3"
      });
      const second = await repo.programs.create({
        ownerId: "user-1",
        mode: "daily",
        title: "Keep me active",
        summary: "Keep me active summary",
        status: "ready",
        audioUrl: "/media/audio/keep-me.mp3"
      });

      const archived = await repo.programs.update({
        id: first.id,
        archivedAt: "2026-05-30T08:00:00.000Z"
      });
      const activePrograms = await repo.programs.listByOwner("user-1", { archived: false });
      const archivedPrograms = await repo.programs.listByOwner("user-1", { archived: true });
      const allPrograms = await repo.programs.listByOwner("user-1");
      const restored = await repo.programs.update({
        id: first.id,
        archivedAt: null
      });

      expect(archived.archivedAt).toBe("2026-05-30T08:00:00.000Z");
      expect(activePrograms.map((program) => program.id)).toEqual([second.id]);
      expect(archivedPrograms.map((program) => program.id)).toEqual([first.id]);
      expect(allPrograms).toHaveLength(2);
      expect(allPrograms.map((program) => program.id).sort()).toEqual([first.id, second.id].sort());
      expect(restored.archivedAt).toBeNull();
    } finally {
      db.close();
    }
  });
});
