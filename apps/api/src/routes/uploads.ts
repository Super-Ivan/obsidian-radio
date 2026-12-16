import { randomUUID } from "node:crypto";

import type { FastifyInstance } from "fastify";

import type { AppContext, UploadRecord } from "../app";

type UploadPayload = {
  filename?: string;
  content?: string;
  contentType?: string;
};

function expireDraft(context: AppContext, id: string) {
  setTimeout(() => {
    const index = context.state.uploads.findIndex((item) => item.id === id);
    if (index >= 0) context.state.uploads.splice(index, 1);
  }, 60 * 60 * 1000).unref();
}

export const registerUploadRoutes = async (app: FastifyInstance, context: AppContext) => {
  app.post("/uploads", async (request, reply) => {
    const payload = (request.body ?? {}) as UploadPayload;

    if (typeof payload.filename !== "string" || !payload.filename.trim() ||
        typeof payload.content !== "string" || !payload.content.trim() ||
        (payload.contentType !== undefined && typeof payload.contentType !== "string")) {
      return reply.code(400).send({ message: "filename and content are required" });
    }

    const upload: UploadRecord = {
      id: randomUUID(),
      filename: payload.filename,
      contentType: payload.contentType ?? "text/plain",
      content: payload.content,
      sizeBytes: Buffer.byteLength(payload.content, "utf8"),
      createdAt: new Date().toISOString()
    };

    context.state.uploads.unshift(upload);
    // Abandoned drafts expire. Capture only the ID, not the Markdown body.
    expireDraft(context, upload.id);

    return reply.code(201).send({
      upload: {
        id: upload.id,
        filename: upload.filename,
        contentType: upload.contentType,
        sizeBytes: upload.sizeBytes,
        createdAt: upload.createdAt
      }
    });
  });
};
