import { deliveryStore } from "./delivery";
import { and, asc, desc, eq, getTableColumns, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";

import {
  createSqliteTestDatabase,
  type DatabaseClient,
  type SqliteDatabase,
  type SqliteTestDatabase
} from "./client";
import {
  type AudioRenditionRow,
  type MaterialDraftRow,
  type JobRow,
  type JobTableRecord,
  type NoteRow,
  type NoteTableRecord,
  type ProgramRow,
  type ProgramTranscript,
  type ProgramTableRecord,
  type SettingsRow,
  type SettingsTableRecord,
  type ScriptDraftRow,
  type SourceItemRow,
  type V2StudioSnapshot,
  jobs,
  notes,
  programs,
  settings as settingsTable
} from "./schema";

export type InMemoryDb = SqliteTestDatabase;

type CreateNoteInput = Omit<NoteRow, "id">;
type EnqueueJobInput = Omit<JobRow, "id" | "status" | "createdAt" | "updatedAt">;
type CreateProgramInput = Omit<
  ProgramRow,
  "id" | "createdAt" | "updatedAt" | "transcript" | "archivedAt"
> & {
  transcript?: ProgramRow["transcript"];
  archivedAt?: ProgramRow["archivedAt"];
};
type UpdateProgramInput = Pick<ProgramRow, "id"> &
  Partial<
    Pick<ProgramRow, "title" | "summary" | "status" | "audioUrl" | "transcript" | "archivedAt">
  >;
type QueueGenerationInput = CreateProgramInput & {
  payload: Record<string, unknown>;
};
type PutSettingsInput = Omit<SettingsRow, "defaultVoice" | "eligibleFolderHistory"> & {
  defaultVoice?: SettingsRow["defaultVoice"];
  eligibleFolderHistory?: SettingsRow["eligibleFolderHistory"];
};
type CreateSourceItemInput = Omit<SourceItemRow, "id" | "createdAt" | "updatedAt">;
type CreateMaterialDraftInput = Omit<MaterialDraftRow, "id" | "createdAt" | "updatedAt">;
type CreateScriptDraftInput = Omit<ScriptDraftRow, "id" | "createdAt" | "updatedAt">;
type CreateAudioRenditionInput = Omit<AudioRenditionRow, "id" | "createdAt" | "updatedAt">;

type RepositoryDatabase = DatabaseClient | InMemoryDb;
const DEFAULT_VOICE = "zh-CN-YunyangNeural";

const parseTags = (tagsJson: string): string[] => JSON.parse(tagsJson) as string[];
const stringifyTags = (tags: string[]): string => JSON.stringify(tags);
const parseEligibleFolders = (eligibleFoldersJson: string): string[] =>
  JSON.parse(eligibleFoldersJson) as string[];
const stringifyEligibleFolders = (eligibleFolders: string[]): string =>
  JSON.stringify(eligibleFolders);
const mergeEligibleFolderHistory = (eligibleFolders: string[], previousHistory: string[]) => {
  const merged: string[] = [];
  const seen = new Set<string>();

  for (const folder of [...eligibleFolders, ...previousHistory]) {
    const normalized = folder.trim();

    if (!normalized || seen.has(normalized)) {
      continue;
    }

    seen.add(normalized);
    merged.push(normalized);
  }

  return merged;
};
const parsePayload = (payloadJson: string): Record<string, unknown> =>
  JSON.parse(payloadJson) as Record<string, unknown>;
const stringifyPayload = (payload: Record<string, unknown>): string => JSON.stringify(payload);
const parseTranscript = (transcriptJson: string | null): ProgramTranscript | null =>
  transcriptJson ? (JSON.parse(transcriptJson) as ProgramTranscript) : null;
const stringifyTranscript = (transcript: ProgramTranscript | null): string | null =>
  transcript ? JSON.stringify(transcript) : null;
const parseJson = <T>(value: string): T => JSON.parse(value) as T;
const stringifyJson = (value: unknown): string => JSON.stringify(value);

const mapNoteRecord = (row: NoteTableRecord): NoteRow => ({
  id: row.id,
  ownerId: row.ownerId,
  sourceId: row.sourceId,
  title: row.title,
  sourcePath: row.sourcePath,
  contentHash: row.contentHash,
  rawMarkdown: row.rawMarkdown,
  plainText: row.plainText,
  tags: parseTags(row.tagsJson),
  estimatedListenMinutes: row.estimatedListenMinutes,
  eligibleForRadio: row.eligibleForRadio
});

const mapJobRecord = (row: JobTableRecord): JobRow => ({
  id: row.id,
  ownerId: row.ownerId,
  kind: row.kind,
  status: row.status,
  payload: parsePayload(row.payloadJson),
  createdAt: row.createdAt ?? new Date(0).toISOString(),
  updatedAt: row.updatedAt ?? row.createdAt ?? new Date(0).toISOString()
});

const mapProgramRecord = (row: ProgramTableRecord): ProgramRow => ({
  id: row.id,
  ownerId: row.ownerId,
  mode: row.mode,
  title: row.title,
  summary: row.summary,
  status: row.status,
  audioUrl: row.audioUrl,
  transcript: parseTranscript(row.transcriptJson ?? null),
  archivedAt: row.archivedAt ?? null,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt
});

const mapSettingsRecord = (row: SettingsTableRecord): SettingsRow => ({
  ownerId: row.ownerId,
  eligibleFolders: parseEligibleFolders(row.eligibleFoldersJson),
  eligibleFolderHistory: parseEligibleFolders(row.eligibleFolderHistoryJson),
  preferUnheardNotes: row.preferUnheardNotes,
  defaultMode: row.defaultMode,
  defaultVoice: row.defaultVoice ?? DEFAULT_VOICE
});

type SourceItemRecord = {
  id: string;
  owner_id: string;
  source_type: SourceItemRow["sourceType"];
  title: string;
  source_uri: string | null;
  raw_content: string;
  content_type: string;
  language: string;
  metadata_json: string;
  created_at: string;
  updated_at: string;
};

type MaterialDraftRecord = {
  id: string;
  owner_id: string;
  title: string;
  status: MaterialDraftRow["status"];
  source_item_ids_json: string;
  blocks_json: string;
  editor_notes: string | null;
  created_at: string;
  updated_at: string;
};

type ScriptDraftRecord = {
  id: string;
  owner_id: string;
  material_draft_id: string;
  script_type: ScriptDraftRow["scriptType"];
  version: number;
  status: ScriptDraftRow["status"];
  full_script: string;
  segments_json: string;
  style_profile_json: string;
  created_by: ScriptDraftRow["createdBy"];
  created_at: string;
  updated_at: string;
};

type AudioRenditionRecord = {
  id: string;
  owner_id: string;
  episode_id: string | null;
  script_draft_id: string;
  provider: string;
  voice_id: string;
  voice_profile_id: string | null;
  request_json: string;
  audio_url: string | null;
  duration_seconds: number | null;
  status: AudioRenditionRow["status"];
  error_message: string | null;
  created_at: string;
  updated_at: string;
};

const mapSourceItemRecord = (row: SourceItemRecord): SourceItemRow => ({
  id: row.id,
  ownerId: row.owner_id,
  sourceType: row.source_type,
  title: row.title,
  sourceUri: row.source_uri,
  rawContent: row.raw_content,
  contentType: row.content_type,
  language: row.language,
  metadata: parseJson<Record<string, unknown>>(row.metadata_json),
  createdAt: row.created_at,
  updatedAt: row.updated_at
});

const mapMaterialDraftRecord = (row: MaterialDraftRecord): MaterialDraftRow => ({
  id: row.id,
  ownerId: row.owner_id,
  title: row.title,
  status: row.status,
  sourceItemIds: parseJson<string[]>(row.source_item_ids_json),
  blocks: parseJson<MaterialDraftRow["blocks"]>(row.blocks_json),
  editorNotes: row.editor_notes,
  createdAt: row.created_at,
  updatedAt: row.updated_at
});

const mapScriptDraftRecord = (row: ScriptDraftRecord): ScriptDraftRow => ({
  id: row.id,
  ownerId: row.owner_id,
  materialDraftId: row.material_draft_id,
  scriptType: row.script_type,
  version: row.version,
  status: row.status,
  fullScript: row.full_script,
  segments: parseJson<ScriptDraftRow["segments"]>(row.segments_json),
  styleProfile: parseJson<Record<string, unknown>>(row.style_profile_json),
  createdBy: row.created_by,
  createdAt: row.created_at,
  updatedAt: row.updated_at
});

const mapAudioRenditionRecord = (row: AudioRenditionRecord): AudioRenditionRow => ({
  id: row.id,
  ownerId: row.owner_id,
  episodeId: row.episode_id,
  scriptDraftId: row.script_draft_id,
  provider: row.provider,
  voiceId: row.voice_id,
  voiceProfileId: row.voice_profile_id,
  request: parseJson<Record<string, unknown>>(row.request_json),
  audioUrl: row.audio_url,
  durationSeconds: row.duration_seconds,
  status: row.status,
  errorMessage: row.error_message,
  createdAt: row.created_at,
  updatedAt: row.updated_at
});

const isInMemoryDb = (db: RepositoryDatabase): db is InMemoryDb =>
  "db" in db && typeof db.close === "function";

const getSqliteClient = (db: DatabaseClient): SqliteDatabase =>
  (db as DatabaseClient & { $client: SqliteDatabase }).$client;

export const createInMemoryDb = (): InMemoryDb => createSqliteTestDatabase();

const ensureRepositorySchema = (db: DatabaseClient) => {
  db.run(sql.raw("CREATE TABLE IF NOT EXISTS radio_preferences (owner TEXT NOT NULL, name TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY(owner,name))"));
  db.run(sql.raw(`
    create table if not exists settings (
      owner_id text primary key,
      eligible_folders_json text not null,
      eligible_folder_history_json text not null,
      prefer_unheard_notes integer not null,
      default_mode text not null,
      default_voice text not null
    )
  `));

  db.run(sql.raw(`
    create table if not exists programs (
      id text primary key,
      owner_id text not null,
      mode text not null,
      title text not null,
      summary text not null,
      status text not null,
      audio_url text,
      transcript_json text,
      archived_at text,
      created_at text not null,
      updated_at text not null
    )
  `));

  db.run(sql.raw(`
    create table if not exists source_items (
      id text primary key,
      owner_id text not null,
      source_type text not null,
      title text not null,
      source_uri text,
      raw_content text not null,
      content_type text not null,
      language text not null,
      metadata_json text not null,
      created_at text not null,
      updated_at text not null
    )
  `));

  db.run(sql.raw(`
    create table if not exists material_drafts (
      id text primary key,
      owner_id text not null,
      title text not null,
      status text not null,
      source_item_ids_json text not null,
      blocks_json text not null,
      editor_notes text,
      created_at text not null,
      updated_at text not null
    )
  `));

  db.run(sql.raw(`
    create table if not exists script_drafts (
      id text primary key,
      owner_id text not null,
      material_draft_id text not null,
      script_type text not null,
      version integer not null,
      status text not null,
      full_script text not null,
      segments_json text not null,
      style_profile_json text not null,
      created_by text not null,
      created_at text not null,
      updated_at text not null
    )
  `));

  db.run(sql.raw(`
    create table if not exists audio_renditions (
      id text primary key,
      owner_id text not null,
      episode_id text,
      script_draft_id text not null,
      provider text not null,
      voice_id text not null,
      voice_profile_id text,
      request_json text not null,
      audio_url text,
      duration_seconds integer,
      status text not null,
      error_message text,
      created_at text not null,
      updated_at text not null
    )
  `));

  const getExistingColumns = (tableName: string) =>
    new Set(
      (
        (db as DatabaseClient & { all: (query: ReturnType<typeof sql.raw>) => Array<{ name: string }> }).all(
          sql.raw(`pragma table_info(${tableName})`)
        ) ?? []
      ).map((column) => column.name)
    );

  const ensureColumn = (tableName: string, columnName: string, statement: string) => {
    if (getExistingColumns(tableName).has(columnName)) {
      return;
    }

    db.run(sql.raw(statement));
  };

  ensureColumn("jobs", "created_at", "alter table jobs add column created_at text");
  ensureColumn("jobs", "updated_at", "alter table jobs add column updated_at text");
  db.run(sql.raw(`
    update jobs
    set created_at = coalesce(created_at, updated_at, '1970-01-01T00:00:00.000Z'),
        updated_at = coalesce(updated_at, created_at, '1970-01-01T00:00:00.000Z')
  `));
  ensureColumn("settings", "default_voice", "alter table settings add column default_voice text");
  db.run(sql.raw(`
    update settings
    set default_voice = coalesce(default_voice, '${DEFAULT_VOICE}')
  `));
  ensureColumn(
    "settings",
    "eligible_folder_history_json",
    "alter table settings add column eligible_folder_history_json text not null default '[]'"
  );
  db.run(sql.raw(`
    update settings
    set eligible_folder_history_json = eligible_folders_json
    where eligible_folder_history_json = '[]'
  `));
  ensureColumn("programs", "transcript_json", "alter table programs add column transcript_json text");
  ensureColumn("programs", "archived_at", "alter table programs add column archived_at text");
};

// Insert all episode/job pairs in one transaction. A bad item rolls back the batch.
function queueBatch(db: DatabaseClient, inputs: QueueGenerationInput[]) {
  return db.transaction((tx) => inputs.map((input) => {
    const timestamp = new Date().toISOString();
    const programRow = {
      id: randomUUID(),
      ownerId: input.ownerId,
      mode: input.mode,
      title: input.title,
      summary: input.summary,
      status: input.status,
      audioUrl: input.audioUrl,
      transcriptJson: stringifyTranscript(input.transcript ?? null),
      archivedAt: input.archivedAt ?? null,
      createdAt: timestamp,
      updatedAt: timestamp
    };

    tx.insert(programs).values(programRow).run();

    const jobRow = {
      id: randomUUID(),
      ownerId: input.ownerId,
      kind: "generate_program" as const,
      status: "queued" as const,
      payloadJson: stringifyPayload({
        ...input.payload,
        programId: programRow.id
      }),
      createdAt: timestamp,
      updatedAt: timestamp
    };

    tx.insert(jobs).values(jobRow).run();

    return {
      program: mapProgramRecord(programRow),
      job: mapJobRecord(jobRow)
    };
  }));
}

const createSqliteRepositories = (db: DatabaseClient) => ({
  delivery: deliveryStore(getSqliteClient(db)),
  preferences: {
    get<T>(owner: string, name: string, fallback: T): T {
      const row = getSqliteClient(db).prepare("SELECT value FROM radio_preferences WHERE owner=? AND name=?").get(owner,name) as {value: string} | undefined;
      return row ? JSON.parse(row.value) as T : fallback;
    },
    put(owner: string, name: string, value: unknown) {
      getSqliteClient(db).prepare("INSERT INTO radio_preferences(owner,name,value) VALUES(?,?,?) ON CONFLICT(owner,name) DO UPDATE SET value=excluded.value").run(owner,name,JSON.stringify(value));
    }
  },
  async ping(): Promise<boolean> {
    getSqliteClient(db).prepare("select 1").get();
    return true;
  },
  sourceItems: {
    async create(input: CreateSourceItemInput): Promise<SourceItemRow> {
      const timestamp = new Date().toISOString();
      const row = {
        id: randomUUID(),
        owner_id: input.ownerId,
        source_type: input.sourceType,
        title: input.title,
        source_uri: input.sourceUri,
        raw_content: input.rawContent,
        content_type: input.contentType,
        language: input.language,
        metadata_json: stringifyJson(input.metadata),
        created_at: timestamp,
        updated_at: timestamp
      };

      getSqliteClient(db)
        .prepare(`
          insert into source_items (
            id,
            owner_id,
            source_type,
            title,
            source_uri,
            raw_content,
            content_type,
            language,
            metadata_json,
            created_at,
            updated_at
          ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          row.id,
          row.owner_id,
          row.source_type,
          row.title,
          row.source_uri,
          row.raw_content,
          row.content_type,
          row.language,
          row.metadata_json,
          row.created_at,
          row.updated_at
        );

      return mapSourceItemRecord(row);
    }
  },
  materialDrafts: {
    async create(input: CreateMaterialDraftInput): Promise<MaterialDraftRow> {
      const timestamp = new Date().toISOString();
      const row = {
        id: randomUUID(),
        owner_id: input.ownerId,
        title: input.title,
        status: input.status,
        source_item_ids_json: stringifyJson(input.sourceItemIds),
        blocks_json: stringifyJson(input.blocks),
        editor_notes: input.editorNotes,
        created_at: timestamp,
        updated_at: timestamp
      };

      getSqliteClient(db)
        .prepare(`
          insert into material_drafts (
            id,
            owner_id,
            title,
            status,
            source_item_ids_json,
            blocks_json,
            editor_notes,
            created_at,
            updated_at
          ) values (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          row.id,
          row.owner_id,
          row.title,
          row.status,
          row.source_item_ids_json,
          row.blocks_json,
          row.editor_notes,
          row.created_at,
          row.updated_at
        );

      return mapMaterialDraftRecord(row);
    }
  },
  scriptDrafts: {
    async create(input: CreateScriptDraftInput): Promise<ScriptDraftRow> {
      const timestamp = new Date().toISOString();
      const row = {
        id: randomUUID(),
        owner_id: input.ownerId,
        material_draft_id: input.materialDraftId,
        script_type: input.scriptType,
        version: input.version,
        status: input.status,
        full_script: input.fullScript,
        segments_json: stringifyJson(input.segments),
        style_profile_json: stringifyJson(input.styleProfile),
        created_by: input.createdBy,
        created_at: timestamp,
        updated_at: timestamp
      };

      getSqliteClient(db)
        .prepare(`
          insert into script_drafts (
            id,
            owner_id,
            material_draft_id,
            script_type,
            version,
            status,
            full_script,
            segments_json,
            style_profile_json,
            created_by,
            created_at,
            updated_at
          ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          row.id,
          row.owner_id,
          row.material_draft_id,
          row.script_type,
          row.version,
          row.status,
          row.full_script,
          row.segments_json,
          row.style_profile_json,
          row.created_by,
          row.created_at,
          row.updated_at
        );

      return mapScriptDraftRecord(row);
    }
  },
  audioRenditions: {
    async create(input: CreateAudioRenditionInput): Promise<AudioRenditionRow> {
      const timestamp = new Date().toISOString();
      const row = {
        id: randomUUID(),
        owner_id: input.ownerId,
        episode_id: input.episodeId,
        script_draft_id: input.scriptDraftId,
        provider: input.provider,
        voice_id: input.voiceId,
        voice_profile_id: input.voiceProfileId,
        request_json: stringifyJson(input.request),
        audio_url: input.audioUrl,
        duration_seconds: input.durationSeconds,
        status: input.status,
        error_message: input.errorMessage,
        created_at: timestamp,
        updated_at: timestamp
      };

      getSqliteClient(db)
        .prepare(`
          insert into audio_renditions (
            id,
            owner_id,
            episode_id,
            script_draft_id,
            provider,
            voice_id,
            voice_profile_id,
            request_json,
            audio_url,
            duration_seconds,
            status,
            error_message,
            created_at,
            updated_at
          ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          row.id,
          row.owner_id,
          row.episode_id,
          row.script_draft_id,
          row.provider,
          row.voice_id,
          row.voice_profile_id,
          row.request_json,
          row.audio_url,
          row.duration_seconds,
          row.status,
          row.error_message,
          row.created_at,
          row.updated_at
        );

      return mapAudioRenditionRecord(row);
    }
  },
  v2Studio: {
    async findLatest(ownerId: string): Promise<V2StudioSnapshot | null> {
      const sqlite = getSqliteClient(db);
      const audioRenditionRecord = sqlite
        .prepare(`
          select *
          from audio_renditions
          where owner_id = ?
          order by created_at desc
          limit 1
        `)
        .get(ownerId) as AudioRenditionRecord | undefined;

      if (!audioRenditionRecord) {
        return null;
      }

      const scriptDraftRecord = sqlite
        .prepare("select * from script_drafts where id = ? and owner_id = ?")
        .get(audioRenditionRecord.script_draft_id, ownerId) as ScriptDraftRecord | undefined;

      if (!scriptDraftRecord) {
        return null;
      }

      const materialDraftRecord = sqlite
        .prepare("select * from material_drafts where id = ? and owner_id = ?")
        .get(scriptDraftRecord.material_draft_id, ownerId) as MaterialDraftRecord | undefined;

      if (!materialDraftRecord) {
        return null;
      }

      const sourceItemId = parseJson<string[]>(materialDraftRecord.source_item_ids_json)[0];
      const sourceItemRecord = sourceItemId
        ? (sqlite
            .prepare("select * from source_items where id = ? and owner_id = ?")
            .get(sourceItemId, ownerId) as SourceItemRecord | undefined)
        : undefined;

      if (!sourceItemRecord) {
        return null;
      }

      return {
        sourceItem: mapSourceItemRecord(sourceItemRecord),
        materialDraft: mapMaterialDraftRecord(materialDraftRecord),
        scriptDraft: mapScriptDraftRecord(scriptDraftRecord),
        audioRendition: mapAudioRenditionRecord(audioRenditionRecord)
      };
    }
  },
  notes: {
    async upsert(input: CreateNoteInput): Promise<NoteRow> {
      const existing = db
        .select()
        .from(notes)
        .where(
          and(
            eq(notes.ownerId, input.ownerId),
            eq(notes.sourcePath, input.sourcePath),
            eq(notes.contentHash, input.contentHash)
          )
        )
        .get();

      if (existing) {
        return mapNoteRecord(existing);
      }

      const row = {
        id: randomUUID(),
        ownerId: input.ownerId,
        sourceId: input.sourceId,
        title: input.title,
        sourcePath: input.sourcePath,
        contentHash: input.contentHash,
        rawMarkdown: input.rawMarkdown,
        plainText: input.plainText,
        tagsJson: stringifyTags(input.tags),
        estimatedListenMinutes: input.estimatedListenMinutes,
        eligibleForRadio: input.eligibleForRadio
      };

      db.insert(notes).values(row).run();

      return mapNoteRecord(row);
    }
  },
  settings: {
    async get(ownerId: string): Promise<SettingsRow> {
      const existing = db.select().from(settingsTable).where(eq(settingsTable.ownerId, ownerId)).get();

      if (existing) {
        return mapSettingsRecord(existing);
      }

      return {
        ownerId,
        eligibleFolders: [],
        eligibleFolderHistory: [],
        preferUnheardNotes: true,
        defaultMode: "daily",
        defaultVoice: DEFAULT_VOICE
      };
    },
    async put(input: PutSettingsInput): Promise<SettingsRow> {
      const eligibleFoldersJson = stringifyEligibleFolders(input.eligibleFolders);
      const sqlite = getSqliteClient(db);
      const existing = db
        .select()
        .from(settingsTable)
        .where(eq(settingsTable.ownerId, input.ownerId))
        .get();
      const defaultVoice = input.defaultVoice ?? existing?.defaultVoice ?? DEFAULT_VOICE;
      const previousHistory = input.eligibleFolderHistory ?? (
        existing ? parseEligibleFolders(existing.eligibleFolderHistoryJson) : []
      );
      const eligibleFolderHistoryJson = stringifyEligibleFolders(
        mergeEligibleFolderHistory(input.eligibleFolders, previousHistory)
      );
      const row = {
        ownerId: input.ownerId,
        eligibleFoldersJson,
        eligibleFolderHistoryJson,
        preferUnheardNotes: input.preferUnheardNotes,
        defaultMode: input.defaultMode,
        defaultVoice
      };

      if (existing) {
        sqlite
          .prepare(`
            update settings
            set eligible_folders_json = ?,
                eligible_folder_history_json = ?,
                prefer_unheard_notes = ?,
                default_mode = ?,
                default_voice = ?
            where owner_id = ?
          `)
          .run(
            eligibleFoldersJson,
            eligibleFolderHistoryJson,
            input.preferUnheardNotes ? 1 : 0,
            input.defaultMode,
            defaultVoice,
            input.ownerId
          );
      } else {
        sqlite
          .prepare(`
            insert into settings (
              owner_id,
              eligible_folders_json,
              eligible_folder_history_json,
              prefer_unheard_notes,
              default_mode,
              default_voice
            ) values (?, ?, ?, ?, ?, ?)
          `)
          .run(
            input.ownerId,
            eligibleFoldersJson,
            eligibleFolderHistoryJson,
            input.preferUnheardNotes ? 1 : 0,
            input.defaultMode,
            defaultVoice
          );
      }

      return mapSettingsRecord(row);
    }
  },
  programs: {
    async create(input: CreateProgramInput): Promise<ProgramRow> {
      const timestamp = new Date().toISOString();
      const row = {
        id: randomUUID(),
        ownerId: input.ownerId,
        mode: input.mode,
        title: input.title,
        summary: input.summary,
        status: input.status,
        audioUrl: input.audioUrl,
        transcriptJson: stringifyTranscript(input.transcript ?? null),
        archivedAt: input.archivedAt ?? null,
        createdAt: timestamp,
        updatedAt: timestamp
      };

      db.insert(programs).values(row).run();

      return mapProgramRecord(row);
    },
    async listByOwner(
      ownerId: string,
      options: { archived?: "all" | boolean; omitTranscript?: boolean } = {}
    ): Promise<ProgramRow[]> {
      const archived = options.archived ?? "all";
      const clauses = [eq(programs.ownerId, ownerId)];

      if (archived !== "all") {
        clauses.push(
          archived
            ? sql`${programs.archivedAt} is not null`
            : sql`${programs.archivedAt} is null`
        );
      }

      return db
        .select({
          ...getTableColumns(programs),
          transcriptJson: options.omitTranscript ? sql<null>`null` : programs.transcriptJson
        })
        .from(programs)
        .where(and(...clauses))
        .orderBy(desc(programs.createdAt))
        .all()
        .map(mapProgramRecord);
    },
    async findById(ownerId: string, id: string): Promise<ProgramRow | null> {
      const row = db
        .select()
        .from(programs)
        .where(and(eq(programs.ownerId, ownerId), eq(programs.id, id)))
        .get();

      return row ? mapProgramRecord(row) : null;
    },
    async findLatestByMode(ownerId: string, mode: ProgramRow["mode"]): Promise<ProgramRow | null> {
      const row = db
        .select()
        .from(programs)
        .where(
          and(
            eq(programs.ownerId, ownerId),
            eq(programs.mode, mode),
            sql`${programs.archivedAt} is null`
          )
        )
        .orderBy(desc(programs.createdAt))
        .get();

      return row ? mapProgramRecord(row) : null;
    },
    async update(input: UpdateProgramInput): Promise<ProgramRow> {
      const existing = db.select().from(programs).where(eq(programs.id, input.id)).get();

      if (!existing) {
        throw new Error(`Program not found: ${input.id}`);
      }

      const row = {
        ...existing,
        title: input.title ?? existing.title,
        summary: input.summary ?? existing.summary,
        status: input.status ?? existing.status,
        audioUrl: input.audioUrl === undefined ? existing.audioUrl : input.audioUrl,
        transcriptJson:
          input.transcript === undefined
            ? existing.transcriptJson
            : stringifyTranscript(input.transcript),
        archivedAt: input.archivedAt === undefined ? existing.archivedAt : input.archivedAt,
        updatedAt: new Date().toISOString()
      };

      db.update(programs)
        .set({
          title: row.title,
          summary: row.summary,
          status: row.status,
          audioUrl: row.audioUrl,
          transcriptJson: row.transcriptJson,
          archivedAt: row.archivedAt,
          updatedAt: row.updatedAt
        })
        .where(eq(programs.id, input.id))
        .run();

      return mapProgramRecord(row);
    },
    async remove(id: string): Promise<void> {
      db.delete(programs).where(eq(programs.id, id)).run();
    }
  },
  jobs: {
    async enqueue(input: EnqueueJobInput): Promise<JobRow> {
      const timestamp = new Date().toISOString();
      const row = {
        id: randomUUID(),
        ownerId: input.ownerId,
        kind: input.kind,
        status: "queued" as const,
        payloadJson: stringifyPayload(input.payload),
        createdAt: timestamp,
        updatedAt: timestamp
      };

      db.insert(jobs).values(row).run();

      return mapJobRecord(row);
    },
    async listQueued(ownerId: string): Promise<JobRow[]> {
      return db
        .select()
        .from(jobs)
        .where(and(eq(jobs.ownerId, ownerId), eq(jobs.status, "queued")))
        .orderBy(desc(jobs.createdAt))
        .all()
        .map(mapJobRecord);
    },
    async listByOwner(ownerId: string): Promise<JobRow[]> {
      return db
        .select()
        .from(jobs)
        .where(eq(jobs.ownerId, ownerId))
        .orderBy(desc(jobs.createdAt))
        .all()
        .map(mapJobRecord);
    },
    // Only project identities. Never materialize every historical Markdown
    // snapshot just to decide whether one path has been used.
    producedDigests(ownerId:string) {
      const rows=getSqliteClient(db).prepare("SELECT DISTINCT json_extract(payload_json,'$.sourceRevision.digest') AS digest FROM jobs WHERE owner_id=? AND status<>'failed' AND kind='generate_program'").all(ownerId) as {digest:string|null}[];
      return new Set(rows.map(row=>row.digest).filter(Boolean));
    },
    produced(ownerId:string,digest:string) {
      return !!getSqliteClient(db).prepare("SELECT 1 FROM jobs WHERE owner_id=? AND status<>'failed' AND json_extract(payload_json,'$.sourceRevision.digest')=? LIMIT 1").get(ownerId,digest);
    },
    hasStory(ownerId:string, id:string) {
      return !!getSqliteClient(db).prepare("SELECT 1 FROM jobs WHERE owner_id=? AND status<>'failed' AND json_extract(payload_json,'$.storyId')=? LIMIT 1").get(ownerId,id);
    },
    vaultHistory(ownerId: string) {
      return getSqliteClient(db).prepare(`
        SELECT json_extract(u.value, '$.filename') AS filename, json_extract(u.value, '$.digest') AS digest,
          CASE WHEN json_extract(u.value,'$.digest') IS NULL THEN json_extract(u.value,'$.content') END AS content
        FROM jobs AS j, json_each(j.payload_json, '$.uploads') AS u
        WHERE j.owner_id = ? AND j.kind = 'generate_program' AND j.status <> 'failed'
          AND u.type = 'object' AND substr(json_extract(u.value, '$.id'), 1, 6) = 'vault:'
          AND json_type(u.value, '$.filename') = 'text'
      `).all(ownerId) as {filename:string; digest?:string; content?:string}[];
    },
    async latestScheduledJob(ownerId: string) {
      return getSqliteClient(db).prepare(`
        SELECT created_at AS createdAt FROM jobs WHERE owner_id = ?
          AND kind = 'generate_program' AND status <> 'failed'
          AND json_extract(payload_json, '$.mode') = 'daily'
        ORDER BY created_at DESC LIMIT 1
      `).get(ownerId) as { createdAt: string } | undefined;
    },
    async statusCounts(ownerId: string): Promise<Record<JobRow["status"], number>> {
      const rows = getSqliteClient(db)
        .prepare("select status, count(*) as count from jobs where owner_id = ? group by status")
        .all(ownerId) as Array<{ status: JobRow["status"]; count: number }>;
      const counts: Record<JobRow["status"], number> = {
        queued: 0,
        running: 0,
        failed: 0,
        completed: 0
      };

      for (const row of rows) {
        counts[row.status] = row.count;
      }

      return counts;
    },
    async claimNext(ownerId: string): Promise<(JobRow & { status: "running" }) | null> {
      return db.transaction((tx) => {
        const next = tx
          .select()
          .from(jobs)
          .where(and(eq(jobs.ownerId, ownerId), eq(jobs.status, "queued")))
          .orderBy(asc(jobs.createdAt))
          .get();

        if (!next) {
          return null;
        }

        const updatedAt = new Date().toISOString();

        tx.update(jobs)
          .set({
            status: "running",
            updatedAt
          })
          .where(eq(jobs.id, next.id))
          .run();

        return mapJobRecord({
          ...next,
          status: "running",
          updatedAt
        }) as JobRow & { status: "running" };
      });
    },
    async complete(job: JobRow & { status: "completed" }): Promise<JobRow & { status: "completed" }> {
      db.update(jobs)
        .set({
          status: job.status,
          updatedAt: job.updatedAt
        })
        .where(eq(jobs.id, job.id))
        .run();

      return job;
    },
    async fail(job: JobRow & { status: "failed" }): Promise<JobRow & { status: "failed" }> {
      db.update(jobs)
        .set({
          status: job.status,
          updatedAt: job.updatedAt
        })
        .where(eq(jobs.id, job.id))
        .run();

      return job;
    }
  },
  generations: {
    // The listener must never observe a ready episode backed by a running job.
    async finish(
      job: JobRow & { status: "completed" | "failed" },
      result: { summary: string; audioUrl: string; transcript: ProgramTranscript } | null
    ) {
      if ((job.status === "completed") !== Boolean(result)) throw new Error("Invalid generation result");
      const programId = job.payload.programId;
      db.transaction((tx) => {
        const updated = tx.update(jobs)
          .set({ status: job.status, updatedAt: job.updatedAt })
          .where(and(eq(jobs.id, job.id), eq(jobs.ownerId, job.ownerId), eq(jobs.status, "running")))
          .run();
        if (updated.changes !== 1) throw new Error("Generation is no longer running");
        if (typeof programId !== "string") {
          if (result) throw new Error("Missing program ID");
          return;
        }
        const program = tx.update(programs)
          .set({
            status: result ? "ready" : "failed",
            summary: result?.summary ?? "生成失败，请检查内容和语音服务后重试。",
            audioUrl: result?.audioUrl ?? null,
            transcriptJson: stringifyTranscript(result?.transcript ?? null),
            updatedAt: job.updatedAt
          })
          .where(and(eq(programs.id, programId), eq(programs.ownerId, job.ownerId)))
          .run();
        if (result && program.changes !== 1) throw new Error("Missing program");
      });
    },
    async queue(input: QueueGenerationInput): Promise<{ program: ProgramRow; job: JobRow }> {
      return queueBatch(db, [input])[0];
    },
    async queueMany(inputs: QueueGenerationInput[]) {
      return queueBatch(db, inputs);
    }
  }
});

export function createRepositories(db: DatabaseClient): ReturnType<typeof createSqliteRepositories>;
export function createRepositories(db: InMemoryDb): ReturnType<typeof createSqliteRepositories>;
export function createRepositories(db: RepositoryDatabase) {
  if (isInMemoryDb(db)) {
    ensureRepositorySchema(db.db);
    return createSqliteRepositories(db.db);
  }

  ensureRepositorySchema(db);
  return createSqliteRepositories(db);
}
