import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

import { createInMemoryDb, createRepositories } from "@obsidian-radio/db/src/index";
import { afterEach, describe, expect, it } from "vitest";

import { cleanupLegacyCorruptedPrograms } from "./cleanup";

describe("cleanupLegacyCorruptedPrograms", () => {
  const tempPaths: string[] = [];

  afterEach(() => {
    while (tempPaths.length > 0) {
      const current = tempPaths.pop();

      if (current) {
        rmSync(current, { force: true, recursive: true });
      }
    }
  });

  it("removes legacy corrupted demo programs and their generated audio files", async () => {
    const db = createInMemoryDb();
    const repositories = createRepositories(db);
    const storageRoot = join(tmpdir(), `obsidian-radio-cleanup-${Date.now()}`);
    const audioDir = join(storageRoot, "audio");
    tempPaths.push(storageRoot);

    mkdirSync(audioDir, { recursive: true });
    writeFileSync(join(audioDir, "legacy-demo.mp3"), "demo");

    try {
      const corrupted = await repositories.programs.create({
        ownerId: "user-1",
        mode: "interactive",
        title: "即时节目：????",
        summary: "??风格的即时收听节目",
        status: "ready",
        audioUrl: "/media/audio/legacy-demo.mp3"
      });
      await repositories.programs.create({
        ownerId: "user-1",
        mode: "interactive",
        title: "即时节目：项目推进",
        summary: "围绕项目推进做了一次中文播报。",
        status: "ready",
        audioUrl: "/media/audio/clean-demo.mp3"
      });

      const result = await cleanupLegacyCorruptedPrograms(repositories, "user-1", storageRoot);
      const programs = await repositories.programs.listByOwner("user-1");

      expect(result).toEqual({
        removedAudioFiles: 1,
        removedPrograms: 1
      });
      expect(programs.map((program) => program.id)).not.toContain(corrupted.id);
      expect(programs).toHaveLength(1);
      expect(existsSync(join(audioDir, "legacy-demo.mp3"))).toBe(false);
    } finally {
      db.close();
    }
  });
});
