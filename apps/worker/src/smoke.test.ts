import { describe, expect, it } from "vitest";

describe("worker bootstrap", () => {
  // 冷启动要 import 整条链路（better-sqlite3 + tts/audio-post），NAS 高负载时
  // 会超过默认 5s；给足余量，避免环境负载造成假失败。
  it("loads the worker bootstrap module", async () => {
    const module = await import("./worker");

    expect(module).toBeTypeOf("object");
  }, 20_000);
});
