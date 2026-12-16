export type DisplaySummaryOptions = {
  maxLength?: number;
  maxListItems?: number;
};

const defaultMaxLength = 220;
const defaultMaxListItems = 2;

const stripMarkdownFormatting = (line: string) =>
  line
    .replace(/^#{1,6}\s+/, "")
    .replace(/^>\s?/, "")
    .replace(/^[-*+]\s+\[(?:x|X|\s)\]\s+/, "")
    .replace(/^[-*+]\s+/, "")
    .replace(/^\d+[.)]\s+/, "")
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, "$1")
    .replace(/\[([^\]]+)\]\((?:https?:\/\/|file:\/\/|\/)[^)]+\)/g, "$1")
    .replace(/https?:\/\/\S+/gi, "")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/[*_~]+/g, "")
    .replace(/\s+/g, " ")
    .trim();

const shouldSkipLine = (line: string) => {
  if (!line) {
    return true;
  }

  if (/^(?:-{3,}|_{3,}|\*{3,})$/.test(line)) {
    return true;
  }

  if (/^\|.*\|$/.test(line) || /^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?$/.test(line)) {
    return true;
  }

  if (/^https?:\/\/\S+$/i.test(line) || /https?:\/\/\S{24,}/i.test(line)) {
    return true;
  }

  if (/!\[[^\]]*]\([^)]+\)/.test(line)) {
    return true;
  }

  if (/\.(?:png|jpe?g|gif|webp|svg|mp3|wav)(?:[?#].*)?$/i.test(line)) {
    return true;
  }

  if (/^(title|tags|date|created|updated|author|status|type):\s*/i.test(line)) {
    return true;
  }

  return false;
};

const truncate = (value: string, maxLength: number) => {
  if (value.length <= maxLength) {
    return value;
  }

  return `${value.slice(0, Math.max(0, maxLength - 3)).trimEnd()}...`;
};

export const createDisplaySummarySnippet = (
  markdown: string | null | undefined,
  options: DisplaySummaryOptions = {}
) => {
  const maxLength = options.maxLength ?? defaultMaxLength;
  const maxListItems = options.maxListItems ?? defaultMaxListItems;
  const rawLines = (markdown ?? "").split(/\r?\n/);
  const lines: string[] = [];
  let inFrontmatter = false;
  let frontmatterChecked = false;
  let inCodeFence = false;
  let listItems = 0;

  for (const rawLine of rawLines) {
    const line = rawLine.trim();

    if (!frontmatterChecked) {
      frontmatterChecked = true;
      if (line === "---") {
        inFrontmatter = true;
        continue;
      }
    } else if (inFrontmatter) {
      if (line === "---") {
        inFrontmatter = false;
      }
      continue;
    }

    if (/^```|^~~~/.test(line)) {
      inCodeFence = !inCodeFence;
      continue;
    }

    if (inCodeFence || shouldSkipLine(line)) {
      continue;
    }

    const isListItem = /^[-*+]\s+|^\d+[.)]\s+/.test(line);
    if (isListItem) {
      listItems += 1;
      if (listItems > maxListItems) {
        continue;
      }
    }

    const cleaned = stripMarkdownFormatting(line);

    if (cleaned) {
      lines.push(cleaned);
    }
  }

  return truncate(lines.join(" ").replace(/\s+/g, " ").trim(), maxLength);
};
