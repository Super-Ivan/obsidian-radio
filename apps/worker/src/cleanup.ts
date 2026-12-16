import { existsSync, rmSync } from "node:fs";
import { resolve, sep } from "node:path";

import type { createRepositories } from "@obsidian-radio/db/src/index";

type WorkerRepositories = ReturnType<typeof createRepositories>;

const isLegacyCorruptedProgram = (program: { title: string; summary: string }) =>
  program.title.includes("????") || program.summary.startsWith("??");

const resolveAudioPath = (storageRoot: string, audioUrl: string | null) => {
  if (!audioUrl || !audioUrl.startsWith("/media/audio/")) {
    return null;
  }

  const filename = audioUrl.slice("/media/audio/".length);
  const audioRoot = resolve(storageRoot, "audio");
  const filePath = resolve(audioRoot, filename);

  if (filePath !== audioRoot && !filePath.startsWith(`${audioRoot}${sep}`)) {
    return null;
  }

  return filePath;
};

export const cleanupLegacyCorruptedPrograms = async (
  repositories: WorkerRepositories,
  ownerId: string,
  storageRoot: string
) => {
  const programs = await repositories.programs.listByOwner(ownerId);
  let removedPrograms = 0;
  let removedAudioFiles = 0;

  for (const program of programs) {
    if (!isLegacyCorruptedProgram(program)) {
      continue;
    }

    const audioPath = resolveAudioPath(storageRoot, program.audioUrl);

    if (audioPath && existsSync(audioPath)) {
      rmSync(audioPath, { force: true });
      removedAudioFiles += 1;
    }

    await repositories.programs.remove(program.id);
    removedPrograms += 1;
  }

  return {
    removedPrograms,
    removedAudioFiles
  };
};
