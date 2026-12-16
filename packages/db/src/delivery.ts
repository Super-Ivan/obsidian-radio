import type { SqliteDatabase } from "./client";
import type { Delivery } from "@obsidian-radio/core/src/delivery";

export type Device = {
  source: string;
  name: string;
  code: string;
  expires: number;
  publicKey?: string;
  revoked?: boolean;
  voice?: string;
  editor?: string;
};

export function deliveryStore(sql: SqliteDatabase) {
  sql.exec(`
    CREATE TABLE IF NOT EXISTS delivery_devices(owner TEXT,source TEXT,data TEXT NOT NULL,PRIMARY KEY(owner,source));
    CREATE TABLE IF NOT EXISTS delivery_receipts(owner TEXT,event TEXT,signature TEXT NOT NULL,result TEXT NOT NULL,PRIMARY KEY(owner,event));
    CREATE TABLE IF NOT EXISTS delivery_items(owner TEXT,source TEXT,item TEXT,event TEXT,revision INTEGER,data TEXT NOT NULL,
      PRIMARY KEY(owner,source,item), UNIQUE(owner,event));
  `);
  function device(owner: string, source: string): Device | undefined {
    const row = sql
      .prepare("SELECT data FROM delivery_devices WHERE owner=? AND source=?")
      .get(owner, source) as { data: string } | undefined;
    return row && JSON.parse(row.data);
  }
  function put(owner: string, value: Device) {
    sql
      .prepare("INSERT OR REPLACE INTO delivery_devices VALUES(?,?,?)")
      .run(owner, value.source, JSON.stringify(value));
  }
  function current(owner: string, id: string): Delivery | undefined {
    const row = sql.prepare("SELECT data FROM delivery_items WHERE owner=? AND event=?").get(owner, id) as
      | { data: string }
      | undefined;
    return row && JSON.parse(row.data);
  }
  return {
    device,
    put,
    current,
    devices(owner: string) {
      return (
        sql.prepare("SELECT data FROM delivery_devices WHERE owner=?").all(owner) as { data: string }[]
      ).map((r) => JSON.parse(r.data) as Device);
    },
    list(owner: string) {
      return (
        sql
          .prepare(
            "SELECT data FROM delivery_items WHERE owner=? AND json_extract(data,'$.operation')='upsert' ORDER BY rowid DESC",
          )
          .all(owner) as { data: string }[]
      ).map((row) => JSON.parse(row.data) as Delivery);
    },
    accept: sql.transaction((owner: string, event: Delivery, signature: string) => {
      const d = device(owner, event.source_id);
      if (!d?.publicKey || d.revoked) return "denied";
      const old = sql
        .prepare("SELECT signature,result FROM delivery_receipts WHERE owner=? AND event=?")
        .get(owner, event.event_id) as { signature: string; result: string } | undefined;
      if (old) return old.signature === signature ? old.result : "conflict";
      const key = [owner, event.source_id, event.item_id];
      const last = sql
        .prepare("SELECT revision FROM delivery_items WHERE owner=? AND source=? AND item=?")
        .get(...key) as { revision: number } | undefined;
      if (last?.revision === event.revision) return "conflict";
      const result = last && last.revision > event.revision ? "stale" : "accepted";
      if (result === "accepted")
        sql
          .prepare("INSERT OR REPLACE INTO delivery_items VALUES(?,?,?,?,?,?)")
          .run(...key, event.event_id, event.revision, JSON.stringify(event));
      sql
        .prepare("INSERT INTO delivery_receipts VALUES(?,?,?,?)")
        .run(owner, event.event_id, signature, result);
      return result;
    }).immediate,
  };
}
