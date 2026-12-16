export type ContentBlockType =
  | "heading"
  | "paragraph"
  | "short_list"
  | "long_list"
  | "ordered_steps"
  | "markdown_table"
  | "blockquote"
  | "code_block"
  | "link"
  | "image"
  | "summary_section"
  | "original_excerpt"
  | "data_dense_paragraph"
  | "metadata";

export type ContentStrategy = "retain" | "summarize" | "skip";
export type ContentFidelity = "high" | "normal" | "low";
export type ContentSection = "summary" | "original" | null;

export type ContentBlock = {
  id: string;
  type: ContentBlockType;
  rawText: string;
  cleanText: string;
  sourceIndex: number;
  strategy: ContentStrategy;
  fidelity: ContentFidelity;
  section: ContentSection;
  headingLevel?: number;
  items?: string[];
  table?: {
    headers: string[];
    rows: string[][];
  };
  codeLanguage?: string;
  imageAlt?: string;
  linkLabel?: string;
};

const summaryHeadingPattern = /^(摘要|总结|概览|要点|tl;?dr)$/i;
const originalHeadingPattern = /^(原文|原文摘录|摘录|正文|全文)$/i;
const bareUrlPattern = /^https?:\/\/\S+$/i;
const imagePattern = /^!\[([^\]]*)\]\(([^)]+)\)\s*$/;
const linkOnlyPattern = /^\[([^\]]+)\]\(([^)]+)\)\s*$/;
const unorderedListPattern = /^\s*[-+*]\s+(.+)$/;
const orderedListPattern = /^\s*\d+[.)、]\s+(.+)$/;
const headingPattern = /^(#{1,6})\s+(.+)$/;
const tableSeparatorCellPattern = /^:?-{3,}:?$/;
const thematicBreakPattern = /^(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/;

const cleanInlineMarkdown = (value: string) =>
  value
    .replace(/^\[(?:x|X|\s)\]\s+/, "")
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/https?:\/\/\S+/gi, "")
    .replace(/<https?:\/\/[^>]+>/gi, "")
    .replace(/(^|\s)>\s*/g, "$1")
    .replace(/[*_~`]/g, "")
    .replace(/\s+/g, " ")
    .trim();

const parseTableRow = (line: string) =>
  line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cleanInlineMarkdown(cell.trim()));

const isTableSeparator = (line: string) => {
  const cells = parseTableRow(line);
  return cells.length > 0 && cells.every((cell) => tableSeparatorCellPattern.test(cell));
};

const isTableStart = (lines: string[], index: number) =>
  lines[index]?.includes("|") &&
  typeof lines[index + 1] === "string" &&
  isTableSeparator(lines[index + 1] ?? "");

const countNumericTokens = (value: string) =>
  value.match(/\d+(?:\.\d+)?(?:%|％)?/g)?.length ?? 0;

const isDataDense = (value: string) => {
  const numericTokens = countNumericTokens(value);
  return numericTokens >= 6 || (numericTokens >= 4 && value.length <= 180);
};

const classifyParagraphType = (
  cleanText: string,
  section: ContentSection
): ContentBlockType => {
  if (isDataDense(cleanText)) {
    return "data_dense_paragraph";
  }

  if (section === "summary") {
    return "summary_section";
  }

  if (section === "original") {
    return "original_excerpt";
  }

  return "paragraph";
};

const defaultsForType = (
  type: ContentBlockType
): Pick<ContentBlock, "strategy" | "fidelity"> => {
  switch (type) {
    case "metadata":
      return { strategy: "skip", fidelity: "low" };
    case "markdown_table":
    case "long_list":
    case "data_dense_paragraph":
    case "code_block":
    case "image":
    case "link":
      return { strategy: "summarize", fidelity: "normal" };
    case "heading":
    case "ordered_steps":
    case "blockquote":
    case "summary_section":
    case "original_excerpt":
      return { strategy: "retain", fidelity: "high" };
    default:
      return { strategy: "retain", fidelity: "normal" };
  }
};

export const parseContentBlocks = (rawMarkdown: string): ContentBlock[] => {
  const lines = rawMarkdown.split(/\r?\n/);
  const blocks: ContentBlock[] = [];
  let index = 0;
  let section: ContentSection = null;

  const addBlock = (
    input: Omit<ContentBlock, "id" | "sourceIndex" | "strategy" | "fidelity"> &
      Partial<Pick<ContentBlock, "strategy" | "fidelity">>
  ) => {
    const sourceIndex = blocks.length;
    const defaults = defaultsForType(input.type);
    blocks.push({
      ...input,
      id: `block-${sourceIndex}`,
      sourceIndex,
      strategy: input.strategy ?? defaults.strategy,
      fidelity: input.fidelity ?? defaults.fidelity
    });
  };

  if (lines[0]?.trim() === "---") {
    const end = lines.findIndex((line, lineIndex) => lineIndex > 0 && line.trim() === "---");

    if (end > 0) {
      addBlock({
        type: "metadata",
        rawText: lines.slice(0, end + 1).join("\n"),
        cleanText: "",
        section: null
      });
      index = end + 1;
    }
  }

  while (index < lines.length) {
    const line = lines[index] ?? "";
    const trimmed = line.trim();

    if (!trimmed) {
      index += 1;
      continue;
    }

    if (thematicBreakPattern.test(trimmed)) {
      index += 1;
      continue;
    }

    const headingMatch = trimmed.match(headingPattern);
    if (headingMatch) {
      const cleanText = cleanInlineMarkdown(headingMatch[2] ?? "");
      addBlock({
        type: "heading",
        rawText: line,
        cleanText,
        section,
        headingLevel: headingMatch[1]?.length ?? 1
      });
      section = summaryHeadingPattern.test(cleanText)
        ? "summary"
        : originalHeadingPattern.test(cleanText)
          ? "original"
          : null;
      index += 1;
      continue;
    }

    if (trimmed.startsWith("```") || trimmed.startsWith("~~~")) {
      const fence = trimmed.slice(0, 3);
      const codeLanguage = trimmed.slice(3).trim();
      const codeLines = [line];
      index += 1;

      while (index < lines.length) {
        const codeLine = lines[index] ?? "";
        codeLines.push(codeLine);
        index += 1;

        if (codeLine.trim().startsWith(fence)) {
          break;
        }
      }

      addBlock({
        type: "code_block",
        rawText: codeLines.join("\n"),
        cleanText: "",
        section,
        codeLanguage
      });
      continue;
    }

    if (isTableStart(lines, index)) {
      const tableLines = [line, lines[index + 1] ?? ""];
      index += 2;

      while (index < lines.length) {
        const tableLine = lines[index] ?? "";
        if (!tableLine.trim() || !tableLine.includes("|")) {
          break;
        }
        tableLines.push(tableLine);
        index += 1;
      }

      const headers = parseTableRow(tableLines[0] ?? "");
      const rows = tableLines.slice(2).map(parseTableRow).filter((row) => row.some(Boolean));
      addBlock({
        type: "markdown_table",
        rawText: tableLines.join("\n"),
        cleanText: [headers.join(" / "), ...rows.map((row) => row.join(" / "))].join("\n"),
        section,
        table: { headers, rows }
      });
      continue;
    }

    const unorderedMatch = line.match(unorderedListPattern);
    const orderedMatch = line.match(orderedListPattern);
    if (unorderedMatch || orderedMatch) {
      const ordered = Boolean(orderedMatch);
      const matcher = ordered ? orderedListPattern : unorderedListPattern;
      const listLines: string[] = [];
      const items: string[] = [];

      while (index < lines.length) {
        const listLine = lines[index] ?? "";
        const match = listLine.match(matcher);
        if (!match) {
          break;
        }

        listLines.push(listLine);
        items.push(cleanInlineMarkdown(match[1] ?? ""));
        index += 1;
      }

      const type: ContentBlockType = ordered
        ? "ordered_steps"
        : items.length >= 6
          ? "long_list"
          : "short_list";
      addBlock({
        type,
        rawText: listLines.join("\n"),
        cleanText: items.join("\n"),
        section,
        items
      });
      continue;
    }

    if (trimmed.startsWith(">")) {
      const quoteLines: string[] = [];
      while (index < lines.length && (lines[index] ?? "").trim().startsWith(">")) {
        quoteLines.push(lines[index] ?? "");
        index += 1;
      }
      addBlock({
        type: "blockquote",
        rawText: quoteLines.join("\n"),
        cleanText: cleanInlineMarkdown(
          quoteLines.map((quoteLine) => quoteLine.replace(/^\s*>\s?/, "")).join(" ")
        ),
        section
      });
      continue;
    }

    const imageMatch = trimmed.match(imagePattern);
    if (imageMatch) {
      const imageAlt = cleanInlineMarkdown(imageMatch[1] ?? "");
      addBlock({
        type: "image",
        rawText: line,
        cleanText: imageAlt,
        section,
        imageAlt
      });
      index += 1;
      continue;
    }

    const linkMatch = trimmed.match(linkOnlyPattern);
    if (linkMatch) {
      const linkLabel = cleanInlineMarkdown(linkMatch[1] ?? "");
      addBlock({
        type: "link",
        rawText: line,
        cleanText: linkLabel,
        section,
        linkLabel
      });
      index += 1;
      continue;
    }

    if (bareUrlPattern.test(trimmed)) {
      addBlock({
        type: "link",
        rawText: line,
        cleanText: "",
        section,
        strategy: "skip",
        fidelity: "low"
      });
      index += 1;
      continue;
    }

    const paragraphLines = [line];
    index += 1;

    while (index < lines.length) {
      const nextLine = lines[index] ?? "";
      const nextTrimmed = nextLine.trim();

      if (
        !nextTrimmed ||
        headingPattern.test(nextTrimmed) ||
        nextTrimmed.startsWith("```") ||
        nextTrimmed.startsWith("~~~") ||
        thematicBreakPattern.test(nextTrimmed) ||
        isTableStart(lines, index) ||
        unorderedListPattern.test(nextLine) ||
        orderedListPattern.test(nextLine) ||
        nextTrimmed.startsWith(">") ||
        imagePattern.test(nextTrimmed) ||
        linkOnlyPattern.test(nextTrimmed) ||
        bareUrlPattern.test(nextTrimmed)
      ) {
        break;
      }

      paragraphLines.push(nextLine);
      index += 1;
    }

    const rawText = paragraphLines.join("\n");
    const cleanText = cleanInlineMarkdown(paragraphLines.join(" "));
    if (cleanText) {
      const type = classifyParagraphType(cleanText, section);
      addBlock({
        type,
        rawText,
        cleanText,
        section,
        fidelity:
          type === "summary_section" || type === "original_excerpt" || section !== null
            ? "high"
            : undefined
      });
    }
  }

  return blocks;
};
