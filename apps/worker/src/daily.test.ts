import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createInMemoryDb, createRepositories } from "@obsidian-radio/db/src/index";

import {
  MIN_NOTE_CHARACTERS,
  isWeeklySchedule,
  queueDailyGenerationIfNeeded,
  shouldRunDailyScheduleAt
} from "./daily";

const timeZone = "Asia/Shanghai";

/** 2026-11-16 是周一；07:00 Asia/Shanghai = 前一天 23:00Z。 */
const mondaySevenAm = new Date("2026-11-15T23:00:00.000Z");
const tuesdaySevenAm = new Date("2026-11-16T23:00:00.000Z");

const LONG_NOTE_BODY =
  "这是一段用于测试选文策略的中文正文，覆盖 600 字下限与排序规则。".repeat(30);

describe("cron matching", () => {
  it("keeps the legacy daily cron behaviour", () => {
    expect(shouldRunDailyScheduleAt("0 7 * * *", mondaySevenAm, timeZone)).toBe(true);
    expect(shouldRunDailyScheduleAt("0 7 * * *", tuesdaySevenAm, timeZone)).toBe(true);
    expect(
      shouldRunDailyScheduleAt("0 7 * * *", new Date("2026-11-16T23:01:00.000Z"), timeZone)
    ).toBe(false);
    expect(shouldRunDailyScheduleAt("30 6 * * *", new Date("2026-11-15T22:30:00.000Z"), timeZone)).toBe(
      true
    );
  });

  it("matches the ISO weekday field for weekly schedules", () => {
    expect(shouldRunDailyScheduleAt("0 7 * * 1", mondaySevenAm, timeZone)).toBe(true);
    // 周二同一时刻不命中每周一
    expect(shouldRunDailyScheduleAt("0 7 * * 1", tuesdaySevenAm, timeZone)).toBe(false);
    expect(shouldRunDailyScheduleAt("0 7 * * 2", tuesdaySevenAm, timeZone)).toBe(true);
    // 列表与区间
    expect(shouldRunDailyScheduleAt("0 7 * * 1,3", mondaySevenAm, timeZone)).toBe(true);
    expect(shouldRunDailyScheduleAt("0 7 * * 1-5", tuesdaySevenAm, timeZone)).toBe(true);
    expect(shouldRunDailyScheduleAt("0 7 * * 1-5", new Date("2026-11-21T23:00:00.000Z"), timeZone)).toBe(
      false
    );
  });

  it("supports day-of-month schedules and rejects malformed cron", () => {
    expect(shouldRunDailyScheduleAt("0 7 17 * *", tuesdaySevenAm, timeZone)).toBe(true);
    expect(shouldRunDailyScheduleAt("0 7 16 * *", tuesdaySevenAm, timeZone)).toBe(false);
    expect(shouldRunDailyScheduleAt("not a cron", mondaySevenAm, timeZone)).toBe(false);
  });

  it("classifies weekly vs daily schedules", () => {
    expect(isWeeklySchedule("0 7 * * 1")).toBe(true);
    expect(isWeeklySchedule("0 7 1 * *")).toBe(true);
    expect(isWeeklySchedule("0 7 * * *")).toBe(false);
    expect(isWeeklySchedule("0 7")).toBe(false);
  });
});

describe("weekly deduplication", () => {
  const createVault = () => {
    const vaultRoot = mkdtempSync(join(tmpdir(), "obsidian-radio-weekly-"));
    mkdirSync(join(vaultRoot, "Notes"), { recursive: true });
    writeFileSync(
      join(vaultRoot, "Notes", "weekly-target.md"),
      `# 周更候选\n\n#radio\n\n${LONG_NOTE_BODY}`
    );

    return vaultRoot;
  };

  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps the daily duplicate reasons for daily crons", async () => {
    const db = createInMemoryDb();
    const repositories = createRepositories(db);

    try {
      vi.useFakeTimers();
      vi.setSystemTime(mondaySevenAm);

      await repositories.generations.queue({
        ownerId: "user-1",
        mode: "daily",
        title: "今日节目：existing",
        summary: "already queued",
        status: "queued",
        audioUrl: null,
        payload: { mode: "daily", triggeredAt: mondaySevenAm.toISOString() }
      });

      const result = await queueDailyGenerationIfNeeded({
        repositories,
        ownerId: "user-1",
        vaultRoot: "unused",
        cronExpression: "0 7 * * *",
        timeZone,
        now: new Date("2026-11-15T23:00:30.000Z")
      });

      // 节目已存在时优先命中「今天已有节目」（与既有 worker.test.ts 行为一致）
      expect(result).toEqual({ status: "skipped", reason: "already-generated-today" });
    } finally {
      db.close();
    }
  });

  it("skips a weekly schedule when this week already produced a program", async () => {
    const db = createInMemoryDb();
    const repositories = createRepositories(db);

    try {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-11-18T01:00:00.000Z"));

      await repositories.generations.queue({
        ownerId: "user-1",
        mode: "daily",
        title: "今日节目：本周已出",
        summary: "created earlier this week",
        status: "ready",
        audioUrl: "/media/audio/earlier.mp3",
        payload: { mode: "daily", triggeredAt: "2026-11-16T07:00:00.000+08:00" }
      });

      const result = await queueDailyGenerationIfNeeded({
        repositories,
        ownerId: "user-1",
        vaultRoot: "unused",
        cronExpression: "0 7 * * 1",
        timeZone,
        now: mondaySevenAm
      });

      expect(result).toEqual({
        status: "skipped",
        reason: "already-generated-this-week"
      });
    } finally {
      db.close();
    }
  });

  it("skips a weekly schedule when this week already has a queued daily job", async () => {
    const db = createInMemoryDb();
    const repositories = createRepositories(db);

    try {
      // 本周一 06:00 已排队的 daily job（周一 07:00 这一轮还没跑）
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-11-15T22:00:00.000Z"));

      await repositories.jobs.enqueue({
        ownerId: "user-1",
        kind: "generate_program",
        payload: {
          mode: "daily",
          triggeredAt: "2026-11-16T06:00:00.000+08:00",
          programId: "program-in-flight"
        }
      });

      const result = await queueDailyGenerationIfNeeded({
        repositories,
        ownerId: "user-1",
        vaultRoot: "unused",
        cronExpression: "0 7 * * 1",
        timeZone,
        now: mondaySevenAm
      });

      expect(result).toEqual({ status: "skipped", reason: "already-queued-this-week" });
    } finally {
      db.close();
    }
  });

  it("queues a new episode when the last program is from a previous week", async () => {
    const db = createInMemoryDb();
    const repositories = createRepositories(db);
    const vaultRoot = createVault();

    try {
      // 先在上周（2026-11-09 周一）落一集，再把时钟拨到本周一 07:00
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-11-08T23:00:00.000Z"));

      await repositories.generations.queue({
        ownerId: "user-1",
        mode: "daily",
        title: "今日节目：上周",
        summary: "previous week",
        status: "ready",
        audioUrl: "/media/audio/previous.mp3",
        payload: { mode: "daily", triggeredAt: "2026-11-09T07:00:00.000+08:00" }
      });

      vi.setSystemTime(mondaySevenAm);
      await repositories.settings.put({
        ownerId: "user-1",
        eligibleFolders: ["Notes"],
        preferUnheardNotes: true,
        defaultMode: "daily",
        defaultVoice: "stella"
      });

      repositories.preferences.put("user-1", "editor", { voiceProvider:"edge", voiceFolders:["Notes"], editFolders:[] });
      const result = await queueDailyGenerationIfNeeded({
        repositories,
        ownerId: "user-1",
        vaultRoot,
        cronExpression: "0 7 * * 1",
        timeZone,
        now: mondaySevenAm
      });

      expect(result.status).toBe("queued");
    } finally {
      rmSync(vaultRoot, { recursive: true, force: true });
      db.close();
    }
  });

  it("reports not-scheduled-day on a weekly cron that does not match today", async () => {
    const db = createInMemoryDb();
    const repositories = createRepositories(db);

    try {
      const result = await queueDailyGenerationIfNeeded({
        repositories,
        ownerId: "user-1",
        vaultRoot: "unused",
        cronExpression: "0 7 * * 1",
        timeZone,
        now: tuesdaySevenAm
      });

      expect(result).toEqual({ status: "skipped", reason: "not-scheduled-day" });
    } finally {
      db.close();
    }
  });
});

describe("vault selection policy", () => {
  it("requires at least 600 characters of body text", () => {
    expect(MIN_NOTE_CHARACTERS).toBe(600);
  });

  it.each([[true,false,false],[false,true,false],[true,true,true]])("short note marked=%s authorized=%s queued=%s", async (marked,authorized,queued) => {
    const db = createInMemoryDb();
    const repositories = createRepositories(db);
    const vaultRoot = mkdtempSync(join(tmpdir(), "obsidian-radio-min-"));

    try {
      vi.useFakeTimers();
      vi.setSystemTime(mondaySevenAm);

      mkdirSync(join(vaultRoot, "Notes"), { recursive: true });
      writeFileSync(
        join(vaultRoot, "Notes", "too-short.md"),
        (marked ? "#radio" : "") + "\n\n这是一篇不足 600 字的笔记。"
      );
      await repositories.settings.put({
        ownerId: "user-1",
        eligibleFolders: ["Notes"],
        preferUnheardNotes: true,
        defaultMode: "daily",
        defaultVoice: "stella"
      });

      if (authorized) repositories.preferences.put("user-1","editor",{voiceProvider:"edge",voiceFolders:["Notes"],editFolders:[]});
      const result = await queueDailyGenerationIfNeeded({
        repositories,
        ownerId: "user-1",
        vaultRoot,
        cronExpression: "0 7 * * *",
        timeZone,
        now: mondaySevenAm
      });

      expect(result.status).toBe(queued ? "queued" : "skipped");
    } finally {
      vi.useRealTimers();
      rmSync(vaultRoot, { recursive: true, force: true });
      db.close();
    }
  });
});
