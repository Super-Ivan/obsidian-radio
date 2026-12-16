import { estimateListenMinutes } from "./duration";
import { markdownToPlainText, type ParsedMarkdownNote } from "./note-parser";

export type SplitNotePart = {
  label: string;
  plainText: string;
};

const extractHeadingSections = (rawMarkdown: string) => {
  const lines = rawMarkdown.split(/\r?\n/);
  const sections: string[] = [];
  const preamble: string[] = [];
  let currentHeading = "";
  let currentLines: string[] = [];
  let sawHeading = false;

  for (const line of lines) {
    if (line.startsWith("## ")) {
      sawHeading = true;
      if (currentHeading || currentLines.length > 0) {
        sections.push([currentHeading, ...currentLines].filter(Boolean).join("\n"));
      }

      currentHeading = line.replace(/^## /, "").trim();
      currentLines = sections.length === 0 ? [...preamble] : [];
      continue;
    }

    if (!sawHeading) {
      preamble.push(line);
      continue;
    }

    currentLines.push(line);
  }

  if (currentHeading || currentLines.length > 0) {
    const leadingLines = sections.length === 0 ? preamble : [];
    sections.push([currentHeading, ...leadingLines, ...currentLines].filter(Boolean).join("\n"));
  }

  return sections
    .map((section) => section.trim())
    .filter(Boolean);
};

const extractParagraphSections = (plainText: string) =>
  plainText
    .split(/\n{2,}/)
    .map((section) => section.trim())
    .filter(Boolean);

export const splitLongNote = (note: ParsedMarkdownNote, maxMinutes: number): SplitNotePart[] => {
  const headingSections = extractHeadingSections(note.rawMarkdown);
  const headingMinutes = headingSections.reduce(
    (total, section) => total + estimateListenMinutes(section),
    0
  );

  if (headingSections.length > 1 && headingMinutes > maxMinutes) {
    return headingSections.map((section, index) => ({
      label: `${note.title} Part ${index + 1}`,
      plainText: markdownToPlainText(section)
    }));
  }

  const paragraphSections = extractParagraphSections(note.plainText);
  if (paragraphSections.length > 1 && estimateListenMinutes(note.plainText) > maxMinutes) {
    return paragraphSections.map((section, index) => ({
      label: `${note.title} Part ${index + 1}`,
      plainText: section
    }));
  }

  return [
    {
      label: `${note.title} Part 1`,
      plainText: note.plainText
    }
  ];
};
