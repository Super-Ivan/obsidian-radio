import { publicEditor, registerEditor, policyFor } from "./editor";
import type { FastifyInstance } from "fastify";

import {
  applyDefaultSettings,
  type AppContext,
  type SettingsRecord
} from "../app";
import { normalizeScope, resolveConfiguredEligibleFolders, resolveVaultScope } from "@obsidian-radio/core/src/vault";
import { resolveTtsProvider } from "../runtime";
import { getChineseVoiceById, listChineseVoices } from "../voices";

type SettingsPayload = {
  eligibleFolders?: string[];
  preferUnheardNotes?: boolean;
  defaultMode?: "daily" | "interactive";
  defaultVoice?: string;
};

export const registerSettingsRoutes = async (app: FastifyInstance, context: AppContext) => {
  registerEditor(app,context);
  app.get("/settings", async () => {
    const settings = applyDefaultSettings(
      await context.repositories.settings.get(context.ownerId)
    );

    return {
      editor: publicEditor(context, settings.eligibleFolders),
      availableFolders: resolveConfiguredEligibleFolders(),
      availableVoices: listChineseVoices(),
      eligibleFolders: settings.eligibleFolders,
      preferUnheardNotes: settings.preferUnheardNotes,
      defaultMode: settings.defaultMode,
      defaultVoice: settings.defaultVoice,
      ttsProvider: resolveTtsProvider()
    };
  });

  app.put("/settings", async (request, reply) => {
    const payload = (request.body ?? {}) as SettingsPayload;
    const folders = payload.eligibleFolders === undefined ? undefined : normalizeScope(payload.eligibleFolders);
    if (folders === null || (folders && (!folders.length || resolveVaultScope(folders).length !== folders.length))) {
      return reply.code(400).send({ message: "请指定有效且已授权的目录" });
    }
    if ((payload.preferUnheardNotes !== undefined && typeof payload.preferUnheardNotes !== "boolean") ||
        (payload.defaultMode !== undefined && !["daily", "interactive"].includes(payload.defaultMode))) {
      return reply.code(400).send({ message: "设置格式无效" });
    }
    const normalizedDefaultVoice =
      typeof payload.defaultVoice === "string" ? payload.defaultVoice.trim() : undefined;

    if (payload.defaultVoice !== undefined) {
      if (!normalizedDefaultVoice || !getChineseVoiceById(normalizedDefaultVoice)) {
        return reply.code(400).send({ message: "不支持的中文声音" });
      }
    }

    const stored = await context.repositories.settings.get(context.ownerId);
    const current = applyDefaultSettings(stored);
    const next: SettingsRecord = {
      eligibleFolders: folders ?? stored.eligibleFolders,
      preferUnheardNotes: payload.preferUnheardNotes ?? current.preferUnheardNotes,
      defaultMode: payload.defaultMode ?? current.defaultMode,
      defaultVoice: normalizedDefaultVoice ?? current.defaultVoice
    };
    if (folders) {
      const policy = policyFor(context);
      context.repositories.preferences.put(context.ownerId,"editor",{ ...policy,
        voiceFolders: policy.voiceFolders.filter(f=>folders.includes(f)),
        editFolders: policy.editFolders.filter(f=>folders.includes(f)) });
    }
    const saved = await context.repositories.settings.put({
      ownerId: context.ownerId,
      ...next
    });

    return {
      availableFolders: resolveConfiguredEligibleFolders(),
      availableVoices: listChineseVoices(),
      editor: publicEditor(context,resolveVaultScope(saved.eligibleFolders)),
      eligibleFolders: resolveVaultScope(saved.eligibleFolders),
      preferUnheardNotes: saved.preferUnheardNotes,
      defaultMode: saved.defaultMode,
      defaultVoice: saved.defaultVoice,
      ttsProvider: resolveTtsProvider()
    };
  });
};
