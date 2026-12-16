import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";

import * as schema from "./schema";

export type SqliteDatabase = Database.Database;
export type DatabaseClient = ReturnType<typeof drizzle<typeof schema>>;
export type SqliteTestDatabase = {
  db: DatabaseClient;
  close: () => void;
};

const schemaStatements = `
  create table if not exists notes (
    id text primary key,
    owner_id text not null,
    source_id text not null,
    title text not null,
    source_path text not null,
    content_hash text not null,
    raw_markdown text not null,
    plain_text text not null,
    tags_json text not null,
    estimated_listen_minutes integer not null,
    eligible_for_radio integer not null
  );

  create table if not exists jobs (
    id text primary key,
    owner_id text not null,
    kind text not null,
    status text not null,
    payload_json text not null
  );
`;

let pragmasLogged = false;

const configurePragmas = (sqlite: SqliteDatabase) => {
  // WAL lets the API read while the worker writes; synchronous=NORMAL is the
  // documented safe pairing with WAL and avoids one fsync per transaction.
  const journalMode = sqlite.pragma("journal_mode = WAL", { simple: true });
  sqlite.pragma("synchronous = NORMAL");
  sqlite.pragma("busy_timeout = 5000");

  if (!pragmasLogged && process.env.NODE_ENV !== "test") {
    pragmasLogged = true;
    console.log(
      `[db] journal_mode=${String(journalMode)} synchronous=${String(
        sqlite.pragma("synchronous", { simple: true })
      )} busy_timeout=${String(sqlite.pragma("busy_timeout", { simple: true }))}`
    );
  }
};

export function createDatabaseClient(sqlite: SqliteDatabase): DatabaseClient {
  sqlite.pragma("foreign_keys = ON");
  configurePragmas(sqlite);
  sqlite.exec(schemaStatements);

  return drizzle(sqlite, { schema });
}

export function createSqliteTestDatabase(): SqliteTestDatabase {
  const sqlite = new Database(":memory:");

  return {
    db: createDatabaseClient(sqlite),
    close: () => sqlite.close()
  };
}
