export type ParseMarkdownNoteInput = {
  sourcePath: string;
  rawMarkdown: string;
};

export type ParsedMarkdownNote = {
  title: string;
  sourcePath: string;
  rawMarkdown: string;
  plainText: string;
  tags: string[];
};

const extractFallbackTitle = (sourcePath: string) =>
  sourcePath.split("/").pop()?.replace(/\.(?:md|markdown|txt)$/i, "") || "Untitled";

const stripMarkdownLine = (line: string) =>
  line
    .replace(/^#{1,6}\s+/, "")
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/^[-+]\s+/, "")
    .replace(/[*_\x60>#]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

// Support the common Obsidian tags forms (scalar, inline array and dash list).
// Do not search arbitrary metadata or fenced examples for scheduling hints.
function inspectNote(markdown: string) {
  const lines = markdown.replace(/^\uFEFF/, "").split(/\r?\n/);
  const tags = new Set<string>();
  const addTag = (value: string) => {
    const tag = value.trim().replace(/^["']|["']$/g, "").replace(/^#/, "");
    if (/^[\p{L}\p{N}_/-]+$/u.test(tag)) tags.add(tag.toLowerCase());
  };
  const end = lines[0]?.trim() === "---"
    ? lines.findIndex((line, index) => index > 0 && line.trim() === "---") : -1;
  if (end > 0) {
    let inTags = false;
    for (const line of lines.slice(1, end)) {
      const field = /^tags?\s*:\s*(.*)$/i.exec(line);
      if (field) {
        inTags = !field[1];
        field[1].replace(/^\[|\]$/g, "").split(",").forEach(addTag);
      } else if (inTags && /^\s*-\s+/.test(line)) {
        addTag(line.replace(/^\s*-\s+/, ""));
      } else if (line.trim()) inTags = false;
    }
  }

  const plainLines: string[] = [];
  let fence = "";
  let title = "";
  for (const line of lines.slice(end + 1)) {
    const marker = /^\s*(\x60{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (marker?.startsWith(fence) && line.trim() === marker) fence = "";
      continue;
    }
    if (marker) {
      fence = marker;
      continue;
    }
    if (!title && line.startsWith("# ")) title = line.slice(2).trim();
    for (const match of line.replace(/\x60[^\x60]*\x60/g, "").matchAll(/(?:^|\s)#([\p{L}\p{N}_/-]+)/gu)) {
      addTag(match[1]);
    }
    const plain = stripMarkdownLine(line.replace(/(^|\s)#radio(?=\s|$)/gi, "$1"));
    if (plain) plainLines.push(plain);
  }
  return { plainText: plainLines.join("\n"), tags: [...tags], title };
}

export const markdownToPlainText = (rawMarkdown: string) => inspectNote(rawMarkdown).plainText;

export const parseMarkdownNote = (input: ParseMarkdownNoteInput): ParsedMarkdownNote => {
  const note = inspectNote(input.rawMarkdown);
  return { ...input, ...note, title: note.title || extractFallbackTitle(input.sourcePath) };
};
