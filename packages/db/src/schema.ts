import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export type JobKind = "generate_program";
export type JobStatus = "queued" | "running" | "failed" | "completed";
export type ProgramMode = "daily" | "interactive";
export type ProgramStatus = "queued" | "ready" | "failed";
export type SourceItemType =
  | "obsidian_vault_folder"
  | "manual_upload"
  | "manual_paste"
  | "web_article"
  | "rss_feed"
  | "api_import";
export type MaterialDraftStatus = "draft" | "ready_for_script" | "archived";
export type ScriptDraftType = "single_narration" | "dialogue" | "interview_style";
export type ScriptDraftStatus = "draft" | "approved" | "rendered" | "archived";
export type ScriptDraftCreatedBy = "rule_based" | "llm_assisted" | "manual";
export type AudioRenditionStatus = "script_ready" | "queued" | "rendering" | "ready" | "failed";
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

export type NoteRow = {
  id: string;
  ownerId: string;
  sourceId: string;
  title: string;
  sourcePath: string;
  contentHash: string;
  rawMarkdown: string;
  plainText: string;
  tags: string[];
  estimatedListenMinutes: number;
  eligibleForRadio: boolean;
};

export type JobRow = {
  id: string;
  ownerId: string;
  kind: JobKind;
  status: JobStatus;
  payload: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
};

export type ProgramRow = {
  id: string;
  ownerId: string;
  mode: ProgramMode;
  title: string;
  summary: string;
  status: ProgramStatus;
  audioUrl: string | null;
  transcript: ProgramTranscript | null;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type SettingsRow = {
  ownerId: string;
  eligibleFolders: string[];
  eligibleFolderHistory: string[];
  preferUnheardNotes: boolean;
  defaultMode: ProgramMode;
  defaultVoice: string;
};

export type MaterialDraftBlock = {
  id: string;
  type: string;
  text: string;
  sourceItemId: string;
  sourceBlockId: string;
  strategy: "retain" | "summarize" | "skip";
  locked: boolean;
};

export type ScriptDraftSegment = {
  id: string;
  speaker: string;
  text: string;
  sourceBlockIds: string[];
  strategy: "retain" | "summarize" | "skip";
  delivery?: Record<string, unknown>;
};

export type SourceItemRow = {
  id: string;
  ownerId: string;
  sourceType: SourceItemType;
  title: string;
  sourceUri: string | null;
  rawContent: string;
  contentType: string;
  language: string;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
};

export type MaterialDraftRow = {
  id: string;
  ownerId: string;
  title: string;
  status: MaterialDraftStatus;
  sourceItemIds: string[];
  blocks: MaterialDraftBlock[];
  editorNotes: string | null;
  createdAt: string;
  updatedAt: string;
};

export type ScriptDraftRow = {
  id: string;
  ownerId: string;
  materialDraftId: string;
  scriptType: ScriptDraftType;
  version: number;
  status: ScriptDraftStatus;
  fullScript: string;
  segments: ScriptDraftSegment[];
  styleProfile: Record<string, unknown>;
  createdBy: ScriptDraftCreatedBy;
  createdAt: string;
  updatedAt: string;
};

export type AudioRenditionRow = {
  id: string;
  ownerId: string;
  episodeId: string | null;
  scriptDraftId: string;
  provider: string;
  voiceId: string;
  voiceProfileId: string | null;
  request: Record<string, unknown>;
  audioUrl: string | null;
  durationSeconds: number | null;
  status: AudioRenditionStatus;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
};

export type V2StudioSnapshot = {
  sourceItem: SourceItemRow;
  materialDraft: MaterialDraftRow;
  scriptDraft: ScriptDraftRow;
  audioRendition: AudioRenditionRow;
};

export const notes = sqliteTable("notes", {
  id: text("id").primaryKey(),
  ownerId: text("owner_id").notNull(),
  sourceId: text("source_id").notNull(),
  title: text("title").notNull(),
  sourcePath: text("source_path").notNull(),
  contentHash: text("content_hash").notNull(),
  rawMarkdown: text("raw_markdown").notNull(),
  plainText: text("plain_text").notNull(),
  tagsJson: text("tags_json").notNull(),
  estimatedListenMinutes: integer("estimated_listen_minutes").notNull(),
  eligibleForRadio: integer("eligible_for_radio", { mode: "boolean" }).notNull()
});

export const jobs = sqliteTable("jobs", {
  id: text("id").primaryKey(),
  ownerId: text("owner_id").notNull(),
  kind: text("kind").$type<JobKind>().notNull(),
  status: text("status").$type<JobStatus>().notNull(),
  payloadJson: text("payload_json").notNull(),
  createdAt: text("created_at"),
  updatedAt: text("updated_at")
});

export const programs = sqliteTable("programs", {
  id: text("id").primaryKey(),
  ownerId: text("owner_id").notNull(),
  mode: text("mode").$type<ProgramMode>().notNull(),
  title: text("title").notNull(),
  summary: text("summary").notNull(),
  status: text("status").$type<ProgramStatus>().notNull(),
  audioUrl: text("audio_url"),
  transcriptJson: text("transcript_json"),
  archivedAt: text("archived_at"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull()
});

export const settings = sqliteTable("settings", {
  ownerId: text("owner_id").primaryKey(),
  eligibleFoldersJson: text("eligible_folders_json").notNull(),
  eligibleFolderHistoryJson: text("eligible_folder_history_json").notNull(),
  preferUnheardNotes: integer("prefer_unheard_notes", { mode: "boolean" }).notNull(),
  defaultMode: text("default_mode").$type<ProgramMode>().notNull(),
  defaultVoice: text("default_voice").notNull()
});

export type NoteTableRecord = typeof notes.$inferSelect;
export type NewNoteTableRecord = typeof notes.$inferInsert;
export type JobTableRecord = typeof jobs.$inferSelect;
export type NewJobTableRecord = typeof jobs.$inferInsert;
export type ProgramTableRecord = typeof programs.$inferSelect;
export type NewProgramTableRecord = typeof programs.$inferInsert;
export type SettingsTableRecord = typeof settings.$inferSelect;
export type NewSettingsTableRecord = typeof settings.$inferInsert;
