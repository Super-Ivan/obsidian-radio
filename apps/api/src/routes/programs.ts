import type { FastifyInstance } from "fastify";

import type { AppContext } from "../app";

type ProgramsQuery = {
  fields?: "summary";
  view?: "all" | "active" | "archived";
};

const isLegacyCorruptedProgram = (program: { title: string; summary: string }) =>
  program.title.includes("????") || program.summary.startsWith("??");

const filterVisiblePrograms = <T extends { title: string; summary: string }>(programs: T[]) =>
  programs.filter((program) => !isLegacyCorruptedProgram(program));

const resolveArchivedFilter = (view: ProgramsQuery["view"]) => {
  if (view === "active") {
    return false;
  }

  if (view === "archived") {
    return true;
  }

  return "all" as const;
};

export const registerProgramRoutes = async (app: FastifyInstance, context: AppContext) => {
  app.get("/programs/today", async () => {
    const todayProgram = await context.repositories.programs.findLatestByMode(
      context.ownerId,
      "daily"
    );

    if (todayProgram && !isLegacyCorruptedProgram(todayProgram)) {
      return todayProgram;
    }

    return {
      id: "today",
      mode: "daily" as const,
      title: "今天还没有节目",
      summary: "",
      status: "ready" as const,
      audioUrl: null,
      transcript: null,
      archivedAt: null,
      createdAt: null,
      updatedAt: null
    };
  });

  app.get("/programs", async (request) => {
    const query = (request.query ?? {}) as ProgramsQuery;
    const archived = resolveArchivedFilter(query.view);
    const omitTranscript = query.fields === "summary";
    const programs = await context.repositories.programs.listByOwner(context.ownerId, {
      archived, omitTranscript
    });
    const visible = filterVisiblePrograms(programs);
    return omitTranscript
      ? visible.map((program) => ({ ...program, transcriptDeferred: true }))
      : visible;
  });

  app.get<{ Params: { id: string } }>("/programs/:id/transcript", async (request, reply) => {
    const program = await context.repositories.programs.findById(context.ownerId, request.params.id);
    if (!program || isLegacyCorruptedProgram(program)) {
      return reply.code(404).send({ message: "节目不存在" });
    }
    return { transcript: program.transcript };
  });

  app.patch("/programs/:id/archive", async (request, reply) => {
    const program = await context.repositories.programs.findById(
      context.ownerId,
      (request.params as { id: string }).id
    );

    if (!program || isLegacyCorruptedProgram(program)) {
      return reply.code(404).send({ message: "节目不存在" });
    }

    const archived = await context.repositories.programs.update({
      id: program.id,
      archivedAt: new Date().toISOString()
    });

    return { program: archived };
  });

  app.patch("/programs/:id/restore", async (request, reply) => {
    const program = await context.repositories.programs.findById(
      context.ownerId,
      (request.params as { id: string }).id
    );

    if (!program || isLegacyCorruptedProgram(program)) {
      return reply.code(404).send({ message: "节目不存在" });
    }

    const restored = await context.repositories.programs.update({
      id: program.id,
      archivedAt: null
    });

    return { program: restored };
  });

  app.delete("/programs/:id", async (request, reply) => {
    const program = await context.repositories.programs.findById(
      context.ownerId,
      (request.params as { id: string }).id
    );

    if (!program || isLegacyCorruptedProgram(program)) {
      return reply.code(404).send({ message: "节目不存在" });
    }

    if (program.status === "queued") {
      return reply.code(409).send({ message: "节目正在排队或合成，请完成后再删除。" });
    }
    await context.repositories.programs.remove(program.id);

    return reply.code(204).send();
  });
};
