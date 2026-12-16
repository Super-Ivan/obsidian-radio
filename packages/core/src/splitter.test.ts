import { describe, expect, it } from "vitest";

import { parseMarkdownNote } from "./note-parser";
import { splitLongNote } from "./splitter";

describe("splitLongNote", () => {
  it("keeps intro content before the first heading in the first split part", () => {
    const note = parseMarkdownNote({
      sourcePath: "/Projects/Intro.md",
      rawMarkdown: [
        "# Intro",
        "",
        "Opening setup before any section heading.",
        "",
        "## Part A",
        "",
        "Alpha details for the first section.",
        "",
        "## Part B",
        "",
        "Beta details for the second section."
      ].join("\n")
    });

    const parts = splitLongNote(note, 1);

    expect(parts).toHaveLength(2);
    expect(parts[0].plainText).toContain("Opening setup before any section heading.");
    expect(parts[0].plainText).toContain("Part A");
    expect(parts[1].plainText).toContain("Part B");
  });

  it("returns plain text for heading-based splits instead of raw markdown", () => {
    const note = parseMarkdownNote({
      sourcePath: "/Projects/Formatting.md",
      rawMarkdown: [
        "# Formatting",
        "",
        "## Part A",
        "",
        "- Bullet item with [link text](https://example.com).",
        "",
        "## Part B",
        "",
        "Paragraph with `inline code` and **bold** text."
      ].join("\n")
    });

    const parts = splitLongNote(note, 1);

    expect(parts).toHaveLength(2);
    expect(parts[0].plainText).toContain("Bullet item with link text.");
    expect(parts[0].plainText).not.toContain("[link text](https://example.com)");
    expect(parts[0].plainText).not.toContain("- ");
    expect(parts[1].plainText).toContain("Paragraph with inline code and bold text.");
    expect(parts[1].plainText).not.toContain("`inline code`");
    expect(parts[1].plainText).not.toContain("**bold**");
  });
});
