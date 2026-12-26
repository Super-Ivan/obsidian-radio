import {describeSource,sha,type SourceRevision} from "@obsidian-radio/core/src/delivery";
import { feedsFor } from "../rss";
import { policyFor } from "./editor";
import { covers, editorId, voiceProvider } from "@obsidian-radio/core/src/editor";
import type { FastifyInstance } from "fastify";

import { parseMarkdownNote } from "@obsidian-radio/core/src/index";

import { applyDefaultSettings, type AppContext, type ProgramMode, type UploadRecord } from "../app";
import { normalizeScope, resolveConfiguredEligibleFolders, selectVaultNoteSnapshots, snapshotUpload } from "@obsidian-radio/core/src/vault";
import { resolveTtsProvider } from "../runtime";
import { getChineseVoiceById } from "../voices";

import { isDirection, type Direction } from "@obsidian-radio/core/src/direction";

type GeneratePayload = {
  direction?: Direction;
  mode?: ProgramMode;
  mood?: string;
  theme?: string;
  voice?: string;
  depthPreference?: "lighter" | "deeper";
  uploadIds?: string[];
  folders?: string[];
  revision?: string;
  storyId?: string;
  deliveryId?:string;
  consent?: string;
};

type UploadSnapshot = Pick<
  UploadRecord,
  "id" | "filename" | "contentType" | "content" | "sizeBytes" | "createdAt"
> & {origin?:{feed:string;link:string;author:string;date:string}};

const resolveUploads = (
  uploads: UploadRecord[],
  uploadIds: string[] | undefined
): { uploads: UploadSnapshot[]; missingUploadIds: string[] } => {
  if (!uploadIds || uploadIds.length === 0) {
    return { uploads: [], missingUploadIds: [] };
  }

  const uploadsById = new Map(uploads.map((upload) => [upload.id, upload] as const));
  const missingUploadIds = uploadIds.filter((uploadId) => !uploadsById.has(uploadId));

  if (missingUploadIds.length > 0) {
    return { uploads: [], missingUploadIds };
  }

  return {
    missingUploadIds: [],
    uploads: uploadIds
      .map((uploadId) => uploadsById.get(uploadId) as UploadRecord)
      .map((upload) => ({
        id: upload.id,
        filename: upload.filename,
        contentType: upload.contentType,
        content: upload.content,
        sizeBytes: upload.sizeBytes,
        createdAt: upload.createdAt
      }))
  };
};

const createProgramTitle = (mode: ProgramMode, theme: string | null) => {
  if (mode === "interactive") {
    return theme ? `即时节目：${theme}` : "即时节目";
  }

  return theme ? `今日节目：${theme}` : "今日节目";
};

export const registerGenerateRoutes = async (app: FastifyInstance, context: AppContext) => {
  app.get("/generate/revisions", async () => {
    const settings = applyDefaultSettings(await context.repositories.settings.get(context.ownerId));
    return selectVaultNoteSnapshots({vaultRoot:context.vaultRoot, folders:settings.eligibleFolders,
      limit:50, versions:"changed", history:context.repositories.jobs.vaultHistory(context.ownerId)
    }).map(n=>({filename:n.filename,title:n.title,digest:snapshotUpload(n).digest}));
  });
  app.post("/generate", async (request, reply) => {
    const payload = (request.body ?? {}) as GeneratePayload;

    if (payload.mode !== "daily" && payload.mode !== "interactive") {
      return reply.code(400).send({ message: "生成模式无效" });
    }

    if (payload.direction !== undefined && !isDirection(payload.direction))
      return reply.code(400).send({message:"不支持的声音导演预设"});
    const mode = payload.mode;
    if (payload.uploadIds !== undefined && (!Array.isArray(payload.uploadIds) ||
        !payload.uploadIds.length || payload.uploadIds.some((id) => typeof id !== "string" || !id) ||
        new Set(payload.uploadIds).size !== payload.uploadIds.length)) {
      return reply.code(400).send({ message: "请选择有效且不重复的上传笔记" });
    }
    if (payload.uploadIds && payload.folders !== undefined) {
      return reply.code(400).send({ message: "请在上传笔记和目录选文中选择一种来源" });
    }
    const normalizedVoice = typeof payload.voice === "string" ? payload.voice.trim() : undefined;

    if (payload.voice !== undefined && (!normalizedVoice || !getChineseVoiceById(normalizedVoice))) {
      return reply.code(400).send({ message: "不支持的中文声音" });
    }

    if (resolveTtsProvider() === "deepseek" && !process.env.DEEPSEEK_API_KEY?.trim()) {
      return reply.code(503).send({ message: "尚未配置 DeepSeek 密钥，节目未入队。" });
    }

    const { uploads: selectedUploads, missingUploadIds } = resolveUploads(
      context.state.uploads,
      payload.uploadIds
    );

    if (missingUploadIds.length > 0) {
      return reply.code(400).send({
        message: "存在未找到的上传内容",
        uploadIds: missingUploadIds
      });
    }

    const effectiveSettings = applyDefaultSettings(
      await context.repositories.settings.get(context.ownerId)
    );
    const effectiveVoice = normalizedVoice ?? effectiveSettings.defaultVoice;

    const folders = payload.folders === undefined ? effectiveSettings.eligibleFolders : normalizeScope(payload.folders);
    if (payload.folders !== undefined) {
      const allowed = new Set([...resolveConfiguredEligibleFolders(), ...effectiveSettings.eligibleFolders]);
      if (!folders?.length || folders.some((folder) => !allowed.has(folder))) {
        return reply.code(400).send({ message: "本次选文目录无效或未授权" });
      }
    }

    if (payload.revision !== undefined && (payload.uploadIds || typeof payload.revision !== "string" || !/^[a-f0-9]{64}$/.test(payload.revision))) {
      return reply.code(400).send({message:"请选择有效的新版笔记"});
    }
    let external: SourceRevision | undefined;
    let deliveryEditor: string | undefined;
    if(payload.deliveryId!==undefined) {
      if(typeof payload.deliveryId!=="string" || payload.storyId!==undefined || payload.revision || payload.uploadIds || payload.folders)
        return reply.code(400).send({message:"请选择一条已接收的内容"});
      const store=context.repositories.delivery;
      const event=store.current(context.ownerId,payload.deliveryId);
      const device=event && store.device(context.ownerId,event.source_id);
      const doc=event?.document;
      if(!event || !device || device.revoked || !doc?.allow_voice || device.voice!==voiceProvider())
        return reply.code(403).send({message:"内容已更新、已撤回或尚未获得双方的语音授权"});
      external=describeSource("push",event.source_id,event.item_id,doc.body,doc.extent,String(event.revision));
      deliveryEditor=doc.allow_edit && device.editor===editorId(policyFor(context),context.ownerId) ? device.editor : undefined;
      selectedUploads.push({id:"push:"+event.event_id,filename:doc.title+".txt",content:doc.body,
        contentType:"text/plain",createdAt:event.updated_at,sizeBytes:Buffer.byteLength(doc.body)});
    }
    if (payload.storyId !== undefined) {
      if (typeof payload.storyId !== "string" || payload.uploadIds || payload.revision || payload.folders)
        return reply.code(400).send({message:"请选择单篇文章"});
      const feed = feedsFor(context).find(f=>f.stories.some(s=>s.id===payload.storyId));
      const story = feed?.stories.find(s=>s.id===payload.storyId);
      if (!feed || !story) return reply.code(404).send({message:"这篇文章已不在收件箱，请刷新"});
      if(story.bridge) return reply.code(409).send({message:"FeedBridge 订阅仅供预览，请从配对设备收件箱制作"});
      if (context.repositories.jobs.hasStory(context.ownerId, story.id))
        return reply.code(409).send({message:"这篇文章已入队或已生成，请到节目库查看"});
      external=describeSource("rss",sha(feed.url),story.itemId??story.id,story.text,story.summary?"summary":"full",story.digest);
      const content = "# "+story.title+"\n\n"+story.text;
      selectedUploads.push({id:"rss:"+story.id, filename:story.title+".md", content, contentType:"text/markdown",
        createdAt:feed.updated, sizeBytes:Buffer.byteLength(content),
        origin:{feed:feed.title,link:story.link,author:story.author,date:story.date}});
    }
    const sources = selectedUploads.length ? selectedUploads : selectVaultNoteSnapshots({
      vaultRoot: context.vaultRoot,
      folders: folders ?? [],
      limit: payload.revision ? 50 : 1,
      versions: payload.revision ? "changed" : "new",
      history: context.repositories.jobs.vaultHistory(context.ownerId)
    }).map(snapshotUpload).filter(n=>!payload.revision || n.digest===payload.revision).slice(0,1);

    if (!sources.length) {
      return reply.code(400).send({
        message: "当前目录范围内没有可用于播报的笔记，请先上传文件或调整目录范围"
      });
    }

    if (sources.some(s=>!parseMarkdownNote({sourcePath:s.filename,rawMarkdown:s.content}).plainText))
      return reply.code(400).send({message:"所选内容中有空稿，请检查后重试"});
    if (payload.consent !== voiceProvider()) return reply.code(403).send({message:"请确认本次云端语音服务"});
    const policy = policyFor(context);
    if(external && context.repositories.jobs.produced(context.ownerId,external.digest))
      return reply.code(409).send({message:"相同正文已入队或制作完成，请到节目库查看"});
    const inputs = sources.map((source) => {
      const note = parseMarkdownNote({sourcePath:source.filename,rawMarkdown:source.content});
      const theme = payload.deliveryId ? source.filename.slice(0,-4) : note.title;
      const sourceRevision=external ?? (selectedUploads.length
        ? describeSource("upload","manual",source.id,note.plainText)
        : describeSource("vault","vault",sha(source.filename),note.plainText));
      return {
        ownerId: context.ownerId,
        mode,
        title: createProgramTitle(mode, theme),
        summary: "节目已加入生成队列。",
        status: "queued" as const,
        audioUrl: null,
        payload: {
          sourceRevision, deliveryId:payload.deliveryId,
          storyId: payload.storyId,
          consent: payload.consent,
          editor: payload.deliveryId ? deliveryEditor : (payload.storyId ? policy.editRss : selectedUploads.length ? policy.editUploads : covers(source.filename,policy.editFolders))
            ? editorId(policy,context.ownerId) : undefined,
          mode, theme, mood: payload.mood, voice: effectiveVoice, direction: payload.direction,
          depthPreference: payload.depthPreference,
          uploadIds: selectedUploads.length ? [source.id] : [],
          uploads: [source],
          settings: { ...effectiveSettings, eligibleFolders: folders }
        }
      };
    });
    const queued = await context.repositories.generations.queueMany(inputs);
    if (payload.uploadIds) {
      const consumed = new Set(payload.uploadIds);
      context.state.uploads = context.state.uploads.filter((upload) => !consumed.has(upload.id));
    }
    const episodes = queued.map(({ job, program }) => ({
      jobId: job.id, programId: program.id, title: program.title, status: job.status
    }));
    // Legacy clients read the first pair. Batch clients use the ordered list.
    return reply.code(202).send({
      jobId: episodes[0].jobId,
      programId: episodes[0].programId,
      status: episodes[0].status,
      mode,
      episodes,
      intent: {
        mood: payload.mood ?? null,
        theme: inputs[0].payload.theme,
        depthPreference: payload.depthPreference ?? null
      }
    });
  });
};
