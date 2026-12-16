import { defaultEligibleFolders } from "@obsidian-radio/core/src/index";

export type EditorialNote = {
  id: string;
  title: string;
  sourcePath: string;
  tags: string[];
  plainText: string;
  estimatedListenMinutes: number;
  lastAiredAt: string | null;
  updatedAt: string;
};

const normalizeTag = (tag: string) => tag.replace(/^#/, "").trim().toLowerCase();

const isApprovedFolder = (sourcePath: string, approvedFolders: readonly string[]) =>
  approvedFolders.some((folder) => sourcePath.startsWith(folder));

const isRadioNote = (note: EditorialNote) =>
  note.tags.some((tag) => normalizeTag(tag) === "radio");

export const selectEditorialCandidates = (input: {
  approvedFolders?: readonly string[];
  notes: EditorialNote[];
}) => {
  const approvedFolders = input.approvedFolders ?? defaultEligibleFolders;

  return input.notes
    .filter((note) => isApprovedFolder(note.sourcePath, approvedFolders))
    .sort((a, b) => {
      const radioDelta = Number(isRadioNote(b)) - Number(isRadioNote(a));

      if (radioDelta !== 0) {
        return radioDelta;
      }

      const replayDelta = Number(Boolean(a.lastAiredAt)) - Number(Boolean(b.lastAiredAt));

      if (replayDelta !== 0) {
        return replayDelta;
      }

      return b.updatedAt.localeCompare(a.updatedAt);
    });
};
