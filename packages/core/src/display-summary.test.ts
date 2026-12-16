import { describe, expect, it } from "vitest";

import { createDisplaySummarySnippet } from "./display-summary";

describe("createDisplaySummarySnippet", () => {
  it("removes markdown display noise without inventing summary claims", () => {
    const source = [
      "---",
      "title: Voice QA",
      "tags: [radio]",
      "---",
      "# Voice QA",
      "",
      "---",
      "",
      "| Voice | Result |",
      "| --- | --- |",
      "| Yunyang | stable |",
      "| Xiaoyi | stable |",
      "",
      "![waveform](assets/audio/voice-chart.png)",
      "",
      "See https://example.com/very/long/path?token=secret for details.",
      "Short link https://x.co should also disappear.",
      "",
      "```sh",
      "edge-tts --voice zh-CN-YunyangNeural",
      "```",
      "",
      "- first usable finding",
      "- second usable finding",
      "- third usable finding",
      "- fourth usable finding",
      "- fifth usable finding",
      "- sixth usable finding",
      "",
      "Default remains zh-CN-YunyangNeural for the release."
    ].join("\n");

    const snippet = createDisplaySummarySnippet(source, { maxLength: 180 });

    expect(snippet).toContain("Voice QA");
    expect(snippet).toContain("Default remains zh-CN-YunyangNeural for the release.");
    expect(snippet).toContain("first usable finding");
    expect(snippet).not.toContain("---");
    expect(snippet).not.toContain("| Voice |");
    expect(snippet).not.toContain("https://example.com");
    expect(snippet).not.toContain("https://x.co");
    expect(snippet).not.toContain("assets/audio/voice-chart.png");
    expect(snippet).not.toContain("edge-tts --voice");
    expect(snippet).not.toContain("sixth usable finding");
  });

  it("keeps legacy plain summaries readable", () => {
    expect(createDisplaySummarySnippet("Legacy summary is already clean.")).toBe(
      "Legacy summary is already clean."
    );
  });
});
