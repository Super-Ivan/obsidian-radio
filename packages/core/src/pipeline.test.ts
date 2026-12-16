import { describe, expect, it } from "vitest";

import { runProgramPipeline } from "./pipeline";

describe("runProgramPipeline", () => {
  it("creates a saved script and audio path", async () => {
    const result = await runProgramPipeline({
      notes: [{ id: "n1", title: "Weekly Review", plainText: "This is the body." }],
      llm: {
        composeProgram: async () => ({
          title: "Today",
          summary: "Summary",
          segments: [
            { type: "host_intro", text: "Welcome" },
            { type: "note_body", text: "This is the body." }
          ]
        })
      },
      tts: {
        synthesize: async () => ({
          audioPath: "/audio/today.mp3",
          durationSeconds: 180
        })
      }
    });

    expect(result.scriptText).toContain("Welcome");
    expect(result.audioPath).toBe("/audio/today.mp3");
  });
});
