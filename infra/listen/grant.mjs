// Operator only. Never expose a grant file, key, or management action over HTTP.
import { randomBytes, createHash } from "node:crypto";
import { writeFileSync, unlinkSync } from "node:fs";

const [, , action, file] = process.argv;
if (!file || !["init","revoke"].includes(action)) throw Error("grant.mjs init|revoke FILE");
if (action === "revoke") unlinkSync(file);
else {
  const key = randomBytes(32).toString("base64url");
  writeFileSync(file, createHash("sha256").update(key).digest("hex"), {flag:"wx",mode:0o600});
  process.stdout.write(key+"\n");
}
