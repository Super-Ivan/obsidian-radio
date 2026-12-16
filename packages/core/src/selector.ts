export type SelectableNote = {
  id: string;
  eligibleForRadio: boolean;
  plainText: string;
  title: string;
  estimatedListenMinutes: number;
  lastAiredAt: string | null;
  updatedAt: string;
};

export type SelectedCandidateUnit = {
  noteId: string;
  title: string;
  minutes: number;
};

const compareNotes = (left: SelectableNote, right: SelectableNote) => {
  const heardDelta = Number(Boolean(left.lastAiredAt)) - Number(Boolean(right.lastAiredAt));
  if (heardDelta !== 0) {
    return heardDelta;
  }

  return right.updatedAt.localeCompare(left.updatedAt);
};

export const selectCandidateUnits = (input: {
  notes: SelectableNote[];
  softMaxMinutes: number;
}): SelectedCandidateUnit[] => {
  return input.notes
    .filter((item) => item.eligibleForRadio && item.plainText.trim())
    .sort(compareNotes)
    .slice(0, 3)
    .map((note) => ({
      noteId: note.id,
      title: note.title,
      minutes: note.estimatedListenMinutes
    }));
};
