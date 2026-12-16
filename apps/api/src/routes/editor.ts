import type { FastifyInstance } from "fastify";
import type { AppContext } from "../app";
import { configured, defaults, providers, seal, voiceProvider, editScript, type Policy } from "@obsidian-radio/core/src/editor";
import { normalizeScope, resolveVaultScope } from "@obsidian-radio/core/src/vault";

export function policyFor(ctx: AppContext) {
  return ctx.repositories.preferences.get(ctx.ownerId,"editor",defaults);
}

export function publicEditor(ctx: AppContext, folders:string[]) {
  const {sealed, ...policy} = policyFor(ctx);
  return { ...policy, voiceFolders: policy.voiceProvider === voiceProvider() ? policy.voiceFolders.filter(f=>folders.includes(f)) : [],
    editFolders: policy.editFolders.filter(f=>folders.includes(f)),
    configured: configured(policyFor(ctx), ctx.ownerId), stored: !!sealed,
    models: Object.fromEntries(Object.entries(providers).map(([id,v]) => [id,v.models])) };
}

export function registerEditor(app: FastifyInstance, ctx: AppContext) {
  app.put("/settings/editor", async (req,reply) => {
    const data = req.body as Policy & {apiKey?:string; clear?:boolean};
    const folders = resolveVaultScope((await ctx.repositories.settings.get(ctx.ownerId)).eligibleFolders);
    const voiceFolders = normalizeScope(data?.voiceFolders);
    const editFolders = normalizeScope(data?.editFolders);
    if (!data || typeof data.provider !== "string" || !Object.hasOwn(providers,data.provider) ||
        typeof data.model !== "string" || !/^[a-zA-Z0-9._:/-]{1,96}$/.test(data.model) ||
        typeof data.enabled !== "boolean" || typeof data.editUploads !== "boolean" || typeof data.editRss !== "boolean" ||
        !voiceFolders || !editFolders || [...voiceFolders,...editFolders].some(f=>!folders.includes(f)) ||
        (data.apiKey !== undefined && (typeof data.apiKey !== "string" || data.apiKey.length > 4096))) {
      return reply.code(400).send({message:"请检查模型和授权目录"});
    }
    const old = policyFor(ctx);
    const policy:Policy = {provider:data.provider, model:data.model, enabled:data.enabled,
      voiceProvider:voiceProvider(), voiceFolders, editFolders, editUploads:data.editUploads, editRss:data.editRss,
      sealed: old.provider === data.provider && !data.clear ? old.sealed : undefined};
    if (data.apiKey?.trim()) {
      try { policy.sealed = seal(data.apiKey.trim(),ctx.ownerId,data.provider); }
      catch { return reply.code(400).send({message:"请在 API 和 Worker 配置相同的 RADIO_EDITOR_SECRET（至少 32 字符）"}); }
    }
    ctx.repositories.preferences.put(ctx.ownerId,"editor",policy);
    return publicEditor(ctx,folders);
  });
  app.post("/settings/editor/test",async () => ({
    ok: !!await editScript(policyFor(ctx),ctx.ownerId,"OK",true)
  }));
}
