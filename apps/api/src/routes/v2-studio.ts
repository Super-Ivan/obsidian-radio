import type { FastifyInstance } from "fastify";

import {
  parseContentBlocks,
  parseMarkdownNote,
  planSingleNarration
} from "@obsidian-radio/core/src/index";
import type { AppContext } from "../app";

type CreateFromTextPayload = {
  title?: string;
  rawContent?: string;
};

const trimText = (value: unknown) => (typeof value === "string" ? value.trim() : "");

export const registerV2StudioRoutes = async (app: FastifyInstance, context: AppContext) => {
  app.get("/v2/studio/latest", async () => ({
    snapshot: await context.repositories.v2Studio.findLatest(context.ownerId)
  }));

  app.post("/v2/studio/from-text", async (request, reply) => {
    const payload = (request.body ?? {}) as CreateFromTextPayload;
    const rawContent = trimText(payload.rawContent);

    if (!rawContent) {
      return reply.code(400).send({ message: "请先粘贴要整理成节目的文字内容" });
    }

    const parsed = parseMarkdownNote({
      sourcePath: "manual-paste.md",
      rawMarkdown: rawContent
    });
    const title = trimText(payload.title) || parsed.title || "未命名 v2 节目";
    const sourceItem = await context.repositories.sourceItems.create({
      ownerId: context.ownerId,
      sourceType: "manual_paste",
      title,
      sourceUri: null,
      rawContent,
      contentType: "text/markdown",
      language: "zh-CN",
      metadata: {
        createdFrom: "v2-studio",
        parser: "parseMarkdownNote"
      }
    });
    const contentBlocks = parseContentBlocks(rawContent);
    const materialDraft = await context.repositories.materialDrafts.create({
      ownerId: context.ownerId,
      title,
      status: "ready_for_script",
      sourceItemIds: [sourceItem.id],
      blocks: contentBlocks.map((block) => ({
        id: block.id,
        type: block.type,
        text: block.cleanText || block.rawText,
        sourceItemId: sourceItem.id,
        sourceBlockId: block.id,
        strategy: block.strategy,
        locked: false
      })),
      editorNotes: "v2 Studio 本地切片：从粘贴文本自动整理素材稿。"
    });
    const narrationPlan = planSingleNarration({
      title,
      blocks: contentBlocks
    });
    const scriptDraft = await context.repositories.scriptDrafts.create({
      ownerId: context.ownerId,
      materialDraftId: materialDraft.id,
      scriptType: "single_narration",
      version: 1,
      status: "approved",
      fullScript: narrationPlan.fullScript,
      segments: narrationPlan.segments.map((segment, index) => ({
        id: `segment-${index}`,
        speaker: "host",
        text: segment.spokenText,
        sourceBlockIds: segment.sourceBlockIds,
        strategy: segment.strategy,
        delivery: {
          pace: "normal",
          emotion: "calm"
        }
      })),
      styleProfile: {
        mode: "single_narration",
        planner: "deterministic-v1.3",
        tone: "calm"
      },
      createdBy: "rule_based"
    });
    const settings = await context.repositories.settings.get(context.ownerId);
    const audioRendition = await context.repositories.audioRenditions.create({
      ownerId: context.ownerId,
      episodeId: null,
      scriptDraftId: scriptDraft.id,
      provider: "edge_tts",
      voiceId: settings.defaultVoice,
      voiceProfileId: null,
      request: {
        renditionType: "local-v2-script-ready",
        rate: "+0%",
        pitch: "+0Hz"
      },
      audioUrl: null,
      durationSeconds: null,
      status: "script_ready",
      errorMessage: null
    });

    return reply.code(201).send({
      snapshot: {
        sourceItem,
        materialDraft,
        scriptDraft,
        audioRendition
      }
    });
  });
};
