import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { createConfiguredSynthesizer } from "./worker";

const capture = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  spawn() {
    const child = new EventEmitter();
    return Object.assign(child, {
      stdout: new EventEmitter(),
      stderr: new EventEmitter(),
      stdin: Object.assign(new EventEmitter(), {
        write(data: string) { capture(JSON.parse(data).voice); },
        end() { child.emit("close", 0); }
      })
    });
  }
}));

it.each([
  ["tide", "zh-CN-YunxiNeural", "zh-CN-YunxiNeural"],
  ["stella", "not-valid", "zh-CN-YunyangNeural"],
  ["tide", "en-US-JennyNeural", "zh-CN-YunyangNeural"],
  ["zh-CN-XiaoxiaoNeural", "stella", "zh-CN-XiaoxiaoNeural"],
  [undefined, "en-US-JennyNeural", "en-US-JennyNeural"],
  [undefined, " zh-CN-liaoning-XiaobeiNeural ", "zh-CN-liaoning-XiaobeiNeural"]
])("passes %s with configured fallback %s through the Edge helper boundary", async (voice, fallback, expected) => {
  const storageRoot = mkdtempSync(join(tmpdir(), "edge-voice-"));
  try {
    capture.mockClear();
    const synthesize = createConfiguredSynthesizer({
      env: { TTS_PROVIDER: "edge", EDGE_TTS_VOICE: fallback }, storageRoot
    });
    await synthesize({
      programId: "test", title: "试读", summary: "虚构片段", voice,
      scriptText: "山林里有一条小溪。", segments: [{ text: "山林里有一条小溪。" }]
    });
    expect(capture).toHaveBeenCalledExactlyOnceWith(expected);
  } finally {
    rmSync(storageRoot, { recursive: true, force: true });
  }
});
