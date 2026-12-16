export type TranscriptSegment = {
  index: number;
  spokenText: string;
  sourceText: string;
  estimatedDurationSeconds: number;
  sourceBlockIds?: string[];
  strategy?: "retain" | "summarize" | "skip";
};

export type ProgramTranscript = {
  fullScript: string;
  sourceTitle: string;
  segments: TranscriptSegment[];
};

export type ProgramRecord = {
  id: string;
  mode: "daily" | "interactive";
  title: string;
  summary: string;
  status: "queued" | "ready" | "failed";
  audioUrl: string | null;
  transcriptDeferred?: boolean;
  transcript: ProgramTranscript | null;
  archivedAt: string | null;
  createdAt: string | null;
  updatedAt: string | null;
};
