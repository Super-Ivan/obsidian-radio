export type BroadcastScriptInput = {
  title: string;
  mode: "daily" | "interactive";
  noteTitle: string;
  plainText: string;
};

const sectionBoundaryPattern = /(?:\r?\n){2,}/;
const headingPattern = /^(第[一二三四五六七八九十百千万0-9]+|[一二三四五六七八九十]+、|[0-9]+[.)．、])/;

const normalizeWhitespace = (value: string) => value.replace(/\s+/g, " ").trim();

const stripProgramPrefix = (value: string) =>
  value.replace(/^(?:今日节目|即时节目)[:：]\s*/, "").trim();

const ensureSentencePunctuation = (value: string) =>
  /[。！？!?；;]$/.test(value) ? value : `${value}。`;

const splitIntoSections = (plainText: string) => {
  const explicitSections = plainText
    .split(sectionBoundaryPattern)
    .map((section) => section.trim())
    .filter(Boolean);

  if (explicitSections.length > 1) {
    return explicitSections;
  }

  return plainText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .reduce<string[]>((sections, line) => {
      const last = sections.at(-1);

      if (!last) {
        sections.push(line);
        return sections;
      }

      if (headingPattern.test(line)) {
        sections.push(line);
        return sections;
      }

      sections[sections.length - 1] = `${last} ${line}`;
      return sections;
    }, []);
};

const mergeHeadingOnlySections = (sections: string[]) => {
  const merged: string[] = [];

  for (const section of sections) {
    const normalizedSection = normalizeWhitespace(section);

    if (!normalizedSection) {
      continue;
    }

    const previous = merged.at(-1);

    if (
      previous &&
      previous.length <= 28 &&
      headingPattern.test(previous) &&
      normalizedSection.length > previous.length
    ) {
      merged[merged.length - 1] = `${previous} ${normalizedSection}`;
      continue;
    }

    merged.push(normalizedSection);
  }

  return merged;
};

const pickOpeningTopic = (input: BroadcastScriptInput) => {
  const cleanedNoteTitle = stripProgramPrefix(input.noteTitle);
  const cleanedProgramTitle = stripProgramPrefix(input.title);

  return cleanedNoteTitle || cleanedProgramTitle || "这期内容";
};

const clipThemeSummary = (sections: string[]) => {
  const firstLongSection = sections.find((section) => section.replace(/\s+/g, "").length >= 36);
  const source = firstLongSection ?? sections[0] ?? "";
  const firstSentence = source.match(/^[^。！？!?；;]+[。！？!?；;]?/)?.[0] ?? source;
  const normalized = normalizeWhitespace(firstSentence).replace(/^[#>*\-0-9.、\s]+/, "");

  if (normalized.length <= 34) {
    return ensureSentencePunctuation(normalized);
  }

  return `${normalized.slice(0, 31).trimEnd()}。`;
};

const createOpening = (input: BroadcastScriptInput, sections: string[]) => {
  const topic = pickOpeningTopic(input);
  const normalizedLength = sections
    .join(" ")
    .replace(/\s+/g, "")
    .length;
  const longForm = normalizedLength >= 600 || sections.length >= 4;
  const opening = `今天这期，讲《${topic}》。`;

  if (!longForm) {
    return opening;
  }

  const themeSummary = clipThemeSummary(sections);

  return `${opening}\n\n重点看${themeSummary}`;
};

export const composeBroadcastScript = (input: BroadcastScriptInput) => {
  const sections = mergeHeadingOnlySections(splitIntoSections(input.plainText)).filter(Boolean);
  const bodySections = sections.length > 0 ? sections : [normalizeWhitespace(input.plainText)].filter(Boolean);
  const opening = createOpening(input, bodySections);

  return [opening, ...bodySections].join("\n\n");
};
