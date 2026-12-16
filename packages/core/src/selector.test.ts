import { describe, expect, it } from "vitest";

import {
  estimateListenMinutes,
  parseMarkdownNote,
  selectCandidateUnits,
  splitLongNote
} from "./index";

const markdown = [
  "# Title",
  "",
  "## Part A",
  "",
  "Alpha words here.",
  "",
  "## Part B",
  "",
  "Beta words here."
].join("\n");

describe("note pipeline", () => {
  it("parses markdown and estimates duration", () => {
    const note = parseMarkdownNote({
      sourcePath: "/Projects/Title.md",
      rawMarkdown: markdown
    });

    expect(note.title).toBe("Title");
    expect(note.plainText).toContain("Part A");
    expect(estimateListenMinutes(note.plainText)).toBeGreaterThan(0);
  });

  it("splits long notes on headings first", () => {
    const note = parseMarkdownNote({
      sourcePath: "/Projects/Title.md",
      rawMarkdown: markdown
    });

    const parts = splitLongNote(note, 1);

    expect(parts).toHaveLength(2);
    expect(parts[0]).toMatchObject({
      label: "Title Part 1"
    });
    expect(parts[0].plainText).toContain("Alpha words here.");
    expect(parts[1].plainText).toContain("Beta words here.");
  });

  it("orders eligible notes by preference and keeps up to three", () => {
    const selected = selectCandidateUnits({
      notes: [
        {
          id: "heard-older",
          eligibleForRadio: true,
          plainText: "heard older",
          title: "Heard Older",
          estimatedListenMinutes: 5,
          lastAiredAt: "2026-04-25T00:00:00Z",
          updatedAt: "2026-05-01T00:00:00Z"
        },
        {
          id: "ineligible",
          eligibleForRadio: false,
          plainText: "ignore me",
          title: "Ignore",
          estimatedListenMinutes: 3,
          lastAiredAt: null,
          updatedAt: "2026-05-03T00:00:00Z"
        },
        {
          id: "unheard-newer",
          eligibleForRadio: true,
          plainText: "unheard newer",
          title: "Unheard Newer",
          estimatedListenMinutes: 12,
          lastAiredAt: null,
          updatedAt: "2026-05-02T00:00:00Z"
        },
        {
          id: "blank",
          eligibleForRadio: true,
          plainText: "   ",
          title: "Blank",
          estimatedListenMinutes: 4,
          lastAiredAt: null,
          updatedAt: "2026-05-04T00:00:00Z"
        },
        {
          id: "unheard-older",
          eligibleForRadio: true,
          plainText: "unheard older",
          title: "Unheard Older",
          estimatedListenMinutes: 10,
          lastAiredAt: null,
          updatedAt: "2026-05-01T00:00:00Z"
        },
        {
          id: "heard-newer",
          eligibleForRadio: true,
          plainText: "heard newer",
          title: "Heard Newer",
          estimatedListenMinutes: 9,
          lastAiredAt: "2026-04-20T00:00:00Z",
          updatedAt: "2026-05-03T00:00:00Z"
        }
      ],
      softMaxMinutes: 20
    });

    expect(selected).toEqual([
      {
        noteId: "unheard-newer",
        title: "Unheard Newer",
        minutes: 12
      },
      {
        noteId: "unheard-older",
        title: "Unheard Older",
        minutes: 10
      },
      {
        noteId: "heard-newer",
        title: "Heard Newer",
        minutes: 9
      }
    ]);
  });
});
