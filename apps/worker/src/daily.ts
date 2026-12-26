import { resolveChineseVoice } from "@obsidian-radio/core/src/voice";
import {describeSource,sha} from "@obsidian-radio/core/src/delivery";
import { defaults, canSchedule, editorId, covers } from "@obsidian-radio/core/src/editor";
import Database from "better-sqlite3";
import { fileURLToPath, pathToFileURL } from "node:url";

import { resolveVaultScope, selectVaultNoteSnapshots, snapshotUpload } from "@obsidian-radio/core/src/vault";
export { MIN_NOTE_CHARACTERS } from "@obsidian-radio/core/src/vault";
import { createDatabaseClient, createRepositories } from "@obsidian-radio/db/src/index";

type WorkerRepositories = ReturnType<typeof createRepositories>;
const defaultDbPath = fileURLToPath(new URL("../../../obsidian-radio.sqlite", import.meta.url));
const defaultVaultRoot = fileURLToPath(new URL("../../../data/vault", import.meta.url));
const defaultScheduleTimeZone = "Asia/Shanghai";

type DailyQueueResult =
  | {
      status: "queued";
      jobId: string;
      programId: string;
    }
  | {
      status: "skipped";
      reason:
        | "not-scheduled-minute"
        | "not-scheduled-day"
        | "already-generated-today"
        | "already-queued-today"
        | "already-generated-this-week"
        | "already-queued-this-week"
        | "no-vault-notes";
    };

const createProgramTitle = (theme: string | null) =>
  theme ? `今日节目：${theme}` : "今日节目";

export const createDailyGenerationPayload = (now = new Date()) => ({
  mode: "daily" as const,
  triggeredAt: now.toISOString()
});

type ClockParts = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
};

const readClockPartsInTimeZone = (now: Date, timeZone: string): ClockParts => {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  });

  const values = Object.fromEntries(
    formatter
      .formatToParts(now)
      .filter((part) => part.type !== "literal")
      .map((part) => [part.type, part.value])
  );

  return {
    year: Number(values.year),
    month: Number(values.month),
    day: Number(values.day),
    hour: Number(values.hour),
    minute: Number(values.minute)
  };
};

const readClockParts = (now: Date, timeZone?: string): ClockParts => {
  if (timeZone) {
    return readClockPartsInTimeZone(now, timeZone);
  }

  return {
    year: now.getFullYear(),
    month: now.getMonth() + 1,
    day: now.getDate(),
    hour: now.getHours(),
    minute: now.getMinutes()
  };
};

const isSameLocalDay = (left: Date, right: Date, timeZone?: string) => {
  const leftParts = readClockParts(left, timeZone);
  const rightParts = readClockParts(right, timeZone);

  return (
    leftParts.year === rightParts.year &&
    leftParts.month === rightParts.month &&
    leftParts.day === rightParts.day
  );
};

type CronFields = {
  minute: string;
  hour: string;
  dayOfMonth: string;
  month: string;
  dayOfWeek: string;
};

/** 支持 2 段（minute hour，历史兼容）与 5 段标准 cron。 */
const parseCronExpression = (cronExpression: string): CronFields | null => {
  const fields = cronExpression.trim().split(/\s+/);

  if (fields.length === 2) {
    return {
      minute: fields[0] as string,
      hour: fields[1] as string,
      dayOfMonth: "*",
      month: "*",
      dayOfWeek: "*"
    };
  }

  if (fields.length !== 5) {
    return null;
  }

  return {
    minute: fields[0] as string,
    hour: fields[1] as string,
    dayOfMonth: fields[2] as string,
    month: fields[3] as string,
    dayOfWeek: fields[4] as string
  };
};

// 字段支持 `*`、星号步进（如 */5）、`a-b`、`a,b` 与单个数字。
const cronFieldMatches = (field: string, value: number): boolean => {
  for (const rawPart of field.split(",")) {
    const part = rawPart.trim();

    if (!part) {
      continue;
    }

    if (part === "*") {
      return true;
    }

    const stepMatch = part.match(/^\*\/(\d+)$/);

    if (stepMatch) {
      const step = Number(stepMatch[1]);

      if (Number.isFinite(step) && step > 0 && value % step === 0) {
        return true;
      }

      continue;
    }

    const rangeMatch = part.match(/^(\d+)-(\d+)$/);

    if (rangeMatch) {
      const start = Number(rangeMatch[1]);
      const end = Number(rangeMatch[2]);

      if (value >= start && value <= end) {
        return true;
      }

      continue;
    }

    if (Number(part) === value) {
      return true;
    }
  }

  return false;
};

const isoWeekdayOfClock = (clock: ClockParts): number => {
  const jsWeekday = new Date(Date.UTC(clock.year, clock.month - 1, clock.day)).getUTCDay();

  return jsWeekday === 0 ? 7 : jsWeekday;
};

/**
 * `dom` 与 `dow` 都是 `*` → 每日；任意一个非 `*` → 每周（按周一起算）。
 * 生产 crontab `0 7 * * 1` 即每周一 07:00。
 */
export const isWeeklySchedule = (cronExpression: string): boolean => {
  const fields = parseCronExpression(cronExpression);

  if (!fields) {
    return false;
  }

  return fields.dayOfMonth !== "*" || fields.dayOfWeek !== "*";
};

export const shouldRunDailyScheduleAt = (
  cronExpression: string,
  now: Date,
  timeZone?: string
): boolean => {
  const fields = parseCronExpression(cronExpression);

  if (!fields) {
    return false;
  }

  const clock = readClockParts(now, timeZone);

  if (!cronFieldMatches(fields.minute, clock.minute)) {
    return false;
  }

  if (!cronFieldMatches(fields.hour, clock.hour)) {
    return false;
  }

  if (fields.month !== "*" && !cronFieldMatches(fields.month, clock.month)) {
    return false;
  }

  if (fields.dayOfMonth !== "*" && !cronFieldMatches(fields.dayOfMonth, clock.day)) {
    return false;
  }

  if (
    fields.dayOfWeek !== "*" &&
    !cronFieldMatches(fields.dayOfWeek, isoWeekdayOfClock(clock))
  ) {
    return false;
  }

  return true;
};

const startOfLocalWeekKey = (parts: ClockParts): number => {
  const dayKey = Date.UTC(parts.year, parts.month - 1, parts.day);
  const dayOffset = isoWeekdayOfClock(parts) - 1;

  return dayKey - dayOffset * 24 * 60 * 60 * 1_000;
};

const isSameLocalWeek = (left: Date, right: Date, timeZone?: string): boolean =>
  startOfLocalWeekKey(readClockParts(left, timeZone)) ===
  startOfLocalWeekKey(readClockParts(right, timeZone));

export const queueDailyGenerationIfNeeded = async ({
  repositories,
  ownerId,
  vaultRoot,
  cronExpression,
  timeZone,
  now = new Date()
}: {
  repositories: WorkerRepositories;
  ownerId: string;
  vaultRoot: string;
  cronExpression: string;
  timeZone?: string;
  now?: Date;
}): Promise<DailyQueueResult> => {
  const weekly = isWeeklySchedule(cronExpression);

  if (!shouldRunDailyScheduleAt(cronExpression, now, timeZone)) {
    return { status: "skipped", reason: weekly ? "not-scheduled-day" : "not-scheduled-minute" };
  }

  const isSameGenerationWindow = (createdAt: Date) =>
    weekly
      ? isSameLocalWeek(createdAt, now, timeZone)
      : isSameLocalDay(createdAt, now, timeZone);

  const latestDailyProgram = await repositories.programs.findLatestByMode(ownerId, "daily");

  if (latestDailyProgram && latestDailyProgram.status !== "failed" && isSameGenerationWindow(new Date(latestDailyProgram.createdAt))) {
    return {
      status: "skipped",
      reason: weekly ? "already-generated-this-week" : "already-generated-today"
    };
  }

  const latestJob = await repositories.jobs.latestScheduledJob(ownerId);
  if (latestJob && isSameGenerationWindow(new Date(latestJob.createdAt))) {
    return {
      status: "skipped",
      reason: weekly ? "already-queued-this-week" : "already-queued-today"
    };
  }

  const settings = await repositories.settings.get(ownerId);
  const folders = resolveVaultScope(settings.eligibleFolders);
  const effectiveSettings = { ...settings, eligibleFolders: folders, defaultVoice: resolveChineseVoice(settings.defaultVoice) };
  const policy = repositories.preferences.get(ownerId, "editor", defaults);
  const [note] = selectVaultNoteSnapshots({
    vaultRoot,
    folders,
    limit: 1,
    history: repositories.jobs.vaultHistory(ownerId),
    accept: path => canSchedule(policy, path)
  });
  if (!note) {
    return { status: "skipped", reason: "no-vault-notes" };
  }

  const effectiveTheme = note.title;
  const payload = createDailyGenerationPayload(now);
  const queued = await repositories.generations.queue({
    ownerId,
    mode: "daily",
    title: createProgramTitle(effectiveTheme),
    summary: "节目已加入生成队列。",
    status: "queued",
    audioUrl: null,
    payload: {
      ...payload,
      sourceRevision:describeSource("vault","vault",sha(note.filename),note.plainText),
      scheduledSource: note.filename,
      editor: covers(note.filename, policy.editFolders) ? editorId(policy, ownerId) : undefined,
      theme: effectiveTheme,
      voice: effectiveSettings.defaultVoice,
      uploads: [snapshotUpload(note)],
      settings: effectiveSettings
    }
  });

  return {
    status: "queued",
    jobId: queued.job.id,
    programId: queued.program.id
  };
};

export const runDailyTriggerFromEnv = async () => {
  const sqlite = new Database(process.env.OBSIDIAN_RADIO_DB_PATH ?? defaultDbPath);
  const repositories = createRepositories(createDatabaseClient(sqlite));

  try {
    const result = await queueDailyGenerationIfNeeded({
      repositories,
      ownerId: process.env.OBSIDIAN_RADIO_OWNER_ID ?? "default-user",
      vaultRoot:
        process.env.OBSIDIAN_RADIO_VAULT_ROOT ?? process.env.VAULT_ROOT ?? defaultVaultRoot,
      cronExpression: process.env.DAILY_CRON ?? "0 7 * * *",
      timeZone: process.env.OBSIDIAN_RADIO_TIMEZONE ?? process.env.TZ ?? defaultScheduleTimeZone
    });
    console.log(`[daily-trigger] ${JSON.stringify(result)}`);
  } finally {
    sqlite.close();
  }
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void runDailyTriggerFromEnv();
}
