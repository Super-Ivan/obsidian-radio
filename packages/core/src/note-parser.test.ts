import { describe, expect, it } from "vitest";
import { parseMarkdownNote } from "./note-parser";

describe("Obsidian source identity", () => {
  it.each(["tags: [radio, 观点]", "tags:\n  - Radio", "tags: radio"])("recognizes %s", (tags) => {
    const note = parseMarkdownNote({ sourcePath: "Inbox/观点.markdown", rawMarkdown: "---\n" + tags + "\n---\n正文" });
    expect(note.tags).toContain("radio");
    expect(note.title).toBe("观点");
    expect(note.plainText).toBe("正文");
  });

  it("ignores tags and titles in fenced examples and arbitrary metadata", () => {
    const note = parseMarkdownNote({
      sourcePath: "note.txt",
      rawMarkdown: "---\ncomment: #radio\n---\n~~~\n# wrong\n#radio\n~~~\n# 正文\n#radio示例"
    });
    expect(note.tags).not.toContain("radio");
    expect(note.title).toBe("正文");
  });
});
