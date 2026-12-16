import { createPublicKey, randomBytes, randomUUID, verify } from "node:crypto";
import Ajv from "ajv";
import formats from "ajv-formats";
import type { FastifyInstance } from "fastify";
import type { AppContext } from "../app";
import schema from "@obsidian-radio/core/src/delivery.schema.json";
import { sha, type Delivery, describeSource } from "@obsidian-radio/core/src/delivery";
import { editorId, voiceProvider } from "@obsidian-radio/core/src/editor";
import { policyFor } from "./editor";

const valid = formats(new Ajv({ strictRequired: false })).compile<Delivery>(schema);
const root = "/settings/bridge";
const deviceRoute = { config: { deviceOnly: true }, bodyLimit: 524288 } as const;
export function registerBridge(app: FastifyInstance, ctx: AppContext) {
  const store = ctx.repositories.delivery;
  const owner = ctx.ownerId;
  let windowEnd = 0,
    requests = 0;
  const limited = () => {
    if (Date.now() > windowEnd) {
      windowEnd = Date.now() + 60000;
      requests = 0;
    }
    return ++requests > 120;
  };
  app.get(root, async () => {
    const produced = ctx.repositories.jobs.producedDigests(owner);
    const devices = store.devices(owner).filter((d) => !d.revoked && (d.publicKey || d.expires > Date.now()));
    return {
      devices: devices.map((d) => ({
        source: d.source,
        name: d.name,
        paired: !!d.publicKey,
        voice: d.voice,
        editor: d.editor,
      })),
      items: store
        .list(owner)
        .filter((e) => devices.some((d) => d.source === e.source_id))
        .map((e) => {
          const { body, ...doc } = e.document!;
          return {
            event: e.event_id,
            source: e.source_id,
            revision: e.revision,
            ...doc,
            preview: body.slice(0, 350),
            produced: produced.has(describeSource("push", e.source_id, e.item_id, body).digest),
          };
        }),
    };
  });
  app.post(root, async (req, reply) => {
    const data = req.body as {
      action: string;
      name?: string;
      source?: string;
      voice?: boolean;
      edit?: boolean;
    };
    if (
      data?.action === "invite" &&
      typeof data.name === "string" &&
      data.name.trim() &&
      data.name.length <= 64
    ) {
      const code = randomBytes(24).toString("base64url");
      const source = randomUUID();
      store.put(owner, { source, name: data.name.trim(), code: sha(code), expires: Date.now() + 600000 });
      reply.header("Cache-Control", "no-store");
      return { pair: source + "." + code };
    }
    const d = typeof data?.source === "string" && store.device(owner, data.source);
    if (!d || d.revoked) return reply.code(404).send({ message: "设备不存在" });
    if (data.action === "revoke")
      store.put(owner, {
        ...d,
        revoked: true,
        publicKey: undefined,
        code: "",
        voice: undefined,
        editor: undefined,
      });
    else if (
      data.action === "permit" &&
      d.publicKey &&
      typeof data.voice === "boolean" &&
      typeof data.edit === "boolean"
    ) {
      store.put(owner, {
        ...d,
        voice: data.voice ? voiceProvider() : undefined,
        editor: data.edit ? editorId(policyFor(ctx), owner) : undefined,
      });
    } else return reply.code(400).send({ message: "设备操作无效" });
    return { ok: true };
  });
  // These two routes never accept a browser session in lieu of the device proof.
  app.post(root + "/v1/pair", deviceRoute, async (req, reply) => {
    if (limited()) return reply.code(429).send();
    const data = req.body as { pair: string; publicKey: string; previousSource?: string };
    const parts = typeof data?.pair === "string" ? data.pair.split(".") : [];
    const device = parts.length === 2 && store.device(owner, parts[0]);
    const reject = (reason: string) => reply.code(403).send({reason});
    if (!device || device.code !== sha(parts[1])) return reject("invalid_invite");
    if (device.revoked) return reject("invalid_invite");
    if (device.expires < Date.now()) return reject("expired_invite");
    if (device.publicKey && device.publicKey !== data.publicKey) return reject("used_invite");
    if (typeof data.previousSource === "string") {
      const previous = store.device(owner, data.previousSource);
      if (!previous?.revoked) return reject("previous_active");
    }
    if (
      typeof data.publicKey !== "string" ||
      data.publicKey.length > 256
    )
      return reply.code(403).send();
    try {
      if (
        createPublicKey({ key: Buffer.from(data.publicKey, "base64"), format: "der", type: "spki" })
          .asymmetricKeyType !== "ed25519"
      )
        return reply.code(403).send();
    } catch {
      return reply.code(403).send();
    }
    store.put(owner, { ...device, publicKey: data.publicKey });
    return { source_id: device.source, ...(typeof data.previousSource === "string" ? {previousRevoked:true} : {}) };
  });
  app.post(root + "/v1/events", deviceRoute, async (req, reply) => {
    if (limited()) return reply.code(429).send();
    const event = req.body;
    if (!valid(event)) return reply.code(400).send({ message: "invalid delivery" });
    const d = store.device(owner, event.source_id);
    const timestamp = req.headers["x-feed-time"],
      signature = req.headers["x-feed-signature"];
    if (
      !d?.publicKey || d.revoked
    ) return reply.code(403).send({reason:"inactive_device"});
    if (
      typeof timestamp !== "string" ||
      !/^\d{13}$/.test(timestamp) ||
      Math.abs(Number(timestamp) - Date.now()) > 90000 ||
      typeof signature !== "string"
    )
      return reply.code(403).send({reason:"invalid_time"});
    const fingerprint = sha(JSON.stringify(event));
    const key = createPublicKey({ key: Buffer.from(d.publicKey, "base64"), format: "der", type: "spki" });
    if (
      !verify(
        null,
        Buffer.from("delivery.v1\n" + timestamp + "\n" + fingerprint),
        key,
        Buffer.from(signature, "base64url"),
      )
    )
      return reply.code(403).send();
    const doc = event.document;
    if (doc && (!doc.body.trim() || !doc.title.trim() || sha(doc.body) !== doc.digest))
      return reply.code(400).send();
    const status = store.accept(owner, event, fingerprint);
    if (status === "denied") return reply.code(403).send();
    if (status === "conflict") return reply.code(409).send();
    return { event_id: event.event_id, status };
  });
}
