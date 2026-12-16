import { registerBridge } from "./routes/bridge";
import { registerFeeds } from "./rss";
import Database from "better-sqlite3";
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import Fastify from "fastify";

import { resolveVaultScope } from "@obsidian-radio/core/src/vault";
import { createDatabaseClient, createRepositories } from "@obsidian-radio/db/src/index";
import type {
  InMemoryDb,
  ProgramMode,
  ProgramRow as ProgramRecord,
  ProgramStatus
} from "@obsidian-radio/db/src/index";
import type { SessionConfig } from "./auth";
import { registerAuthGuard } from "./plugins/auth";
import { registerAuthRoutes } from "./routes/auth";
import { registerGenerateRoutes } from "./routes/generate";
import { registerHealthRoutes } from "./routes/health";
import { registerMediaRoutes } from "./routes/media";
import { registerProgramRoutes } from "./routes/programs";
import { registerSettingsRoutes } from "./routes/settings";
import { registerUploadRoutes } from "./routes/uploads";
import { registerV2StudioRoutes } from "./routes/v2-studio";
import { DEFAULT_BODY_LIMIT } from "./runtime";
import { resolveDefaultVoice } from "./voices";

export { DEFAULT_BODY_LIMIT } from "./runtime";
export { resolveBuildSha, resolveTtsProvider, type TtsProvider } from "./runtime";

export type UploadRecord = {
  id: string;
  filename: string;
  contentType: string;
  content: string;
  sizeBytes: number;
  createdAt: string;
};

export type SettingsRecord = {
  eligibleFolders: string[];
  preferUnheardNotes: boolean;
  defaultMode: ProgramMode;
  defaultVoice: string;
};

export type AppState = {
  uploads: UploadRecord[];
};

export type SynthesizeVoicePreviewInput = {
  outputPath: string;
  text: string;
  voiceId: string;
};

export type SynthesizeVoicePreview = (
  input: SynthesizeVoicePreviewInput
) => Promise<void>;

export type AppContext = {
  auth: SessionConfig;
  ownerId: string;
  repositories: ReturnType<typeof createRepositories>;
  state: AppState;
  synthesizeVoicePreview: SynthesizeVoicePreview;
  storageRoot: string;
  vaultRoot: string;
};

export type BuildAppOptions = {
  auth?: Partial<SessionConfig>;
  bodyLimit?: number;
  db?: InMemoryDb;
  offlineFeeds?: boolean | "manual";
  dbPath?: string;
  logger?: boolean;
  state?: AppState;
  storageRoot?: string;
  synthesizeVoicePreview?: SynthesizeVoicePreview;
  vaultRoot?: string;
};

const createDefaultState = (): AppState => ({
  uploads: []
});

/**
 * 结构化日志走 Fastify 内置 pino：默认只记录 method/url/statusCode/耗时。
 * 关掉 cookie 与正文——两者都可能是凭据或私人笔记。
 */
const createLoggerOption = (enabled: boolean) => {
  if (!enabled) {
    return false;
  }

  return {
    level: process.env.LOG_LEVEL?.trim() || "info",
    redact: {
      paths: [
        "req.headers.cookie",
        "req.headers.authorization",
        "res.headers.set-cookie",
        'res.headers["set-cookie"]'
      ],
      censor: "[redacted]"
    }
  };
};

export const defaultDbPath = fileURLToPath(
  new URL("../../../obsidian-radio.sqlite", import.meta.url)
);

export const defaultStorageRoot = fileURLToPath(
  new URL("../../../data/storage", import.meta.url)
);

export const defaultVaultRoot = fileURLToPath(new URL("../../../data/vault", import.meta.url));

const createVoicePreviewSynthesizer = (): SynthesizeVoicePreview => {
  const pythonBin = process.env.EDGE_TTS_PYTHON_BIN ?? process.env.PYTHON_BIN ?? "python";
  const helperPath = fileURLToPath(
    new URL("../../worker/scripts/edge_tts_synthesize.py", import.meta.url)
  );

  return async ({ outputPath, text, voiceId }) => {
    mkdirSync(dirname(outputPath), { recursive: true });

    await new Promise<void>((resolve, reject) => {
      const child = spawn(pythonBin, ["-u", helperPath], {
        stdio: ["pipe", "pipe", "pipe"]
      });
      let stderr = "";

      child.stdout.on("data", () => {
        // ignore helper stdout for now
      });
      child.stderr.on("data", (chunk: Buffer | string) => {
        stderr += chunk.toString();
      });
      child.on("error", reject);
      child.on("close", (code) => {
        if (code === 0) {
          resolve();
          return;
        }

        reject(new Error(stderr.trim() || `edge-tts exited with code ${code ?? "unknown"}`));
      });
      child.stdin.write(
        JSON.stringify({
          output: outputPath,
          text,
          voice: voiceId
        })
      );
      child.stdin.end();
    });
  };
};

export const applyDefaultSettings = (settings: SettingsRecord): SettingsRecord => ({
  ...settings,
  defaultVoice: resolveDefaultVoice(settings.defaultVoice),
  eligibleFolders: resolveVaultScope(settings.eligibleFolders)
});

export const buildApp = async (options: BuildAppOptions = {}) => {
  const app = Fastify({
    bodyLimit: options.bodyLimit ?? DEFAULT_BODY_LIMIT,
    logger: createLoggerOption(options.logger ?? process.env.NODE_ENV !== "test")
  });
  let ownedSqlite: Database.Database | null = null;
  let repositories: ReturnType<typeof createRepositories>;

  if (options.db) {
    repositories = createRepositories(options.db);
  } else {
    ownedSqlite = new Database(
      options.dbPath ?? process.env.OBSIDIAN_RADIO_DB_PATH ?? defaultDbPath
    );
    repositories = createRepositories(createDatabaseClient(ownedSqlite));
  }
  const context: AppContext = {
    auth: {
      cookieName: options.auth?.cookieName ?? "session",
      password: options.auth?.password ?? process.env.APP_PASSWORD ?? "change-me",
      secret:
        options.auth?.secret ?? process.env.SESSION_SECRET ?? "replace-with-32-char-secret"
    },
    ownerId: process.env.OBSIDIAN_RADIO_OWNER_ID ?? "default-user",
    repositories,
    state: options.state ?? createDefaultState(),
    synthesizeVoicePreview:
      options.synthesizeVoicePreview ?? createVoicePreviewSynthesizer(),
    storageRoot:
      options.storageRoot ??
      process.env.OBSIDIAN_RADIO_STORAGE_ROOT ??
      process.env.STORAGE_ROOT ??
      defaultStorageRoot,
    vaultRoot:
      options.vaultRoot ??
      process.env.OBSIDIAN_RADIO_VAULT_ROOT ??
      process.env.VAULT_ROOT ??
      defaultVaultRoot
  };

  // 鉴权钩子必须先于所有路由注册，P0 契约要求除登录/健康检查外全部校验会话。
  registerAuthGuard(app, context.auth);

  await registerAuthRoutes(app, context);
  await registerHealthRoutes(app, context);
  await registerMediaRoutes(app, context);
  await registerProgramRoutes(app, context);
  registerBridge(app,context);
  registerFeeds(app, context, undefined, options.offlineFeeds);
  await registerGenerateRoutes(app, context);
  await registerSettingsRoutes(app, context);
  await registerUploadRoutes(app, context);
  await registerV2StudioRoutes(app, context);

  if (ownedSqlite) {
    app.addHook("onClose", async () => {
      ownedSqlite.close();
    });
  }

  return app;
};

export type { ProgramMode, ProgramRecord, ProgramStatus };
