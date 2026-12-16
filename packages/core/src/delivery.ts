import { createHash } from "node:crypto";

export type Delivery = {
  schema_version: 1;
  event_id: string;
  source_id: string;
  item_id: string;
  revision: number;
  operation: "upsert" | "withdraw";
  updated_at: string;
  published_at?: string;
  document?: {
    title: string;
    body: string;
    format: "text/plain";
    extent: "summary" | "full";
    digest: string;
    allow_voice: boolean;
    allow_edit: boolean;
    tags?: string[];
    origin?: string;
  };
};
export const sha = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");
export type SourceRevision = {
  channel: "vault" | "upload" | "rss" | "push";
  source_id: string;
  item_id: string;
  revision: string;
  digest: string;
  extent: "full" | "summary";
};
export function describeSource(
  channel: SourceRevision["channel"],
  source: string,
  item: string,
  body: string,
  extent: SourceRevision["extent"] = "full",
  revision?: string,
): SourceRevision {
  const digest = sha(body.normalize("NFC").replace(/\s+/gu, " ").trim());
  return { channel, source_id: source, item_id: item, revision: revision ?? digest, digest, extent };
}
