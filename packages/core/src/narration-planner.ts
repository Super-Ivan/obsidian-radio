import type {
  ContentBlock,
  ContentStrategy
} from "./content-ir";

export type NarrationSegment = {
  spokenText: string;
  sourceText: string;
  sourceBlockIds: string[];
  strategy: ContentStrategy;
};

export type SingleNarrationPlan = {
  fullScript: string;
  segments: NarrationSegment[];
};

const terminalPunctuationPattern = /[。！？!?：:”’"']$/;
const ensureTerminalPunctuation = (value: string) =>
  terminalPunctuationPattern.test(value.trim()) ? value.trim() : `${value.trim()}。`;

const normalizeForComparison = (value: string) =>
  value
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, "")
    .replace(/[\s，。；：、,.!?！？;:'"“”‘’（）()[\]{}<>《》]/g, "");

const createBigrams = (value: string) => {
  const normalized = normalizeForComparison(value);
  const bigrams = new Set<string>();

  if (normalized.length < 2) {
    if (normalized) {
      bigrams.add(normalized);
    }
    return bigrams;
  }

  for (let index = 0; index < normalized.length - 1; index += 1) {
    bigrams.add(normalized.slice(index, index + 2));
  }

  return bigrams;
};

const textSimilarity = (left: string, right: string) => {
  const normalizedLeft = normalizeForComparison(left);
  const normalizedRight = normalizeForComparison(right);

  if (!normalizedLeft || !normalizedRight) {
    return 0;
  }

  if (normalizedLeft.includes(normalizedRight) || normalizedRight.includes(normalizedLeft)) {
    return Math.min(normalizedLeft.length, normalizedRight.length) /
      Math.max(normalizedLeft.length, normalizedRight.length);
  }

  const leftBigrams = createBigrams(left);
  const rightBigrams = createBigrams(right);
  const intersection = [...leftBigrams].filter((item) => rightBigrams.has(item)).length;
  const union = new Set([...leftBigrams, ...rightBigrams]).size;
  return union > 0 ? intersection / union : 0;
};

const splitSentences = (value: string) =>
  value
    .split(/(?<=[。！？!?；;])\s*/)
    .map((sentence) => sentence.trim())
    .filter(Boolean);

const summarizeTable = (block: ContentBlock) => {
  const headers = block.table?.headers.filter(Boolean) ?? [];
  const rows = block.table?.rows ?? [];
  const comparison = headers.length > 0 ? headers.join("、") : "多个维度";
  const representativeItems = rows
    .map((row) => row[0]?.trim())
    .filter((item): item is string => Boolean(item))
    .slice(0, 3);
  const itemSummary =
    representativeItems.length > 0
      ? `代表项包括${representativeItems.join("、")}。`
      : "";

  return `这张表比较了${comparison}，共有 ${rows.length} 项。${itemSummary}`;
};

const summarizeList = (block: ContentBlock) => {
  const items = block.items?.filter(Boolean) ?? [];

  if (block.type === "ordered_steps") {
    return items
      .map((item, index) => `第${index + 1}，${ensureTerminalPunctuation(item)}`)
      .join("");
  }

  if (block.type === "short_list") {
    return `这里有 ${items.length} 点。${items
      .map((item, index) => `第${index + 1}，${ensureTerminalPunctuation(item)}`)
      .join("")}`;
  }

  const priorityPattern = /(必须|关键|重点|风险|注意|结论|建议|不可|不要)/;
  const selectedItems = [
    ...items.slice(0, 3),
    ...items.filter((item) => priorityPattern.test(item))
  ]
    .filter((item, index, all) => all.indexOf(item) === index)
    .slice(0, 5);

  return `原文列出 ${items.length} 项，不逐项展开，重点包括${selectedItems.join("、")}。`;
};

const dataSignalPattern =
  /(同比|环比|上升|下降|增加|减少|增长|降低|从.+到|排名|占比|最高|最低|超过|不足)/;

const summarizeDataParagraph = (value: string) => {
  const clauses = value
    .split(/[；;。]/)
    .map((clause) => clause.trim())
    .filter(Boolean);
  const signaled = clauses.filter((clause) => dataSignalPattern.test(clause));
  const selected = (signaled.length > 0 ? signaled : clauses).slice(0, 2);

  return selected.map(ensureTerminalPunctuation).join("");
};

const removeSummaryDuplication = (value: string, summarySentences: string[]) =>
  splitSentences(value)
    .filter(
      (sentence) =>
        !summarySentences.some((summarySentence) => textSimilarity(sentence, summarySentence) >= 0.72)
    )
    .join("");

const createSegment = (
  block: ContentBlock,
  spokenText: string,
  strategy: ContentStrategy = block.strategy
): NarrationSegment | null => {
  const normalized = spokenText.trim();
  if (!normalized || !normalizeForComparison(normalized)) {
    return null;
  }

  return {
    spokenText: ensureTerminalPunctuation(normalized),
    sourceText:
      block.type === "markdown_table"
        ? block.rawText
        : block.type === "code_block"
          ? `代码块${block.codeLanguage ? `（${block.codeLanguage}）` : ""}，逐行内容已省略。`
          : block.cleanText || block.rawText,
    sourceBlockIds: [block.id],
    strategy
  };
};

export const planSingleNarration = ({
  title,
  blocks
}: {
  title: string;
  blocks: ContentBlock[];
}): SingleNarrationPlan => {
  const segments: NarrationSegment[] = [];
  const firstSourceBlock =
    blocks.find((block) => block.type === "heading") ??
    blocks.find((block) => block.strategy !== "skip");

  if (firstSourceBlock) {
    const opening = createSegment(firstSourceBlock, `今天这期，讲《${title}》。`, "retain");
    if (opening) {
      segments.push(opening);
    }
  }

  const firstHeadingId = blocks.find((block) => block.type === "heading")?.id;
  const summarySentences = blocks
    .filter((block) => block.type === "summary_section")
    .flatMap((block) => splitSentences(block.cleanText));

  for (const block of blocks) {
    let segment: NarrationSegment | null = null;

    switch (block.type) {
      case "metadata":
        break;
      case "heading":
        if (
          block.id !== firstHeadingId &&
          block.cleanText &&
          block.cleanText !== "摘要" &&
          block.cleanText !== "总结" &&
          block.cleanText !== "原文" &&
          block.cleanText !== "原文摘录"
        ) {
          segment = createSegment(block, block.cleanText);
        }
        break;
      case "paragraph":
      case "summary_section":
        segment = createSegment(block, block.cleanText);
        break;
      case "original_excerpt": {
        const uniqueText = removeSummaryDuplication(block.cleanText, summarySentences);
        segment = createSegment(block, uniqueText);
        break;
      }
      case "data_dense_paragraph": {
        const uniqueText =
          block.section === "original"
            ? removeSummaryDuplication(block.cleanText, summarySentences)
            : block.cleanText;
        segment = createSegment(block, summarizeDataParagraph(uniqueText), "summarize");
        break;
      }
      case "short_list":
      case "long_list":
      case "ordered_steps":
        segment = createSegment(block, summarizeList(block), block.strategy);
        break;
      case "markdown_table":
        segment = createSegment(block, summarizeTable(block), "summarize");
        break;
      case "blockquote":
        segment = createSegment(block, `原文引用：“${block.cleanText}”`, "retain");
        break;
      case "code_block":
        segment = createSegment(
          block,
          `原文附有一段${block.codeLanguage ? ` ${block.codeLanguage} ` : ""}代码，这里不逐行朗读`,
          "summarize"
        );
        break;
      case "image":
        if (block.imageAlt) {
          segment = createSegment(
            block,
            `原文这里有一张图，说明“${block.imageAlt}”`,
            "summarize"
          );
        }
        break;
      case "link":
        if (block.linkLabel) {
          segment = createSegment(
            block,
            `原文附有“${block.linkLabel}”链接，这里不朗读完整网址`,
            "summarize"
          );
        }
        break;
    }

    if (segment) {
      segments.push(segment);
    }
  }

  return {
    fullScript: segments.map((segment) => segment.spokenText).join("\n\n"),
    segments
  };
};
