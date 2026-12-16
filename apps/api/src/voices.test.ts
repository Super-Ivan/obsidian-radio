import { describe, expect, it } from "vitest";

import { defaultChineseVoiceId, listChineseVoices } from "./voices";

describe("voices", () => {
  it("returns the stable mainland Mandarin edge voice catalog", () => {
    const voices = listChineseVoices();

    expect(defaultChineseVoiceId).toBe("zh-CN-YunyangNeural");
    expect(voices.every((voice) => voice.id.startsWith("zh-"))).toBe(true);
    expect(voices).toEqual([
      expect.objectContaining({
        id: "zh-CN-XiaoxiaoNeural",
        label: "晓晓",
        gender: "female"
      }),
      expect.objectContaining({
        id: "zh-CN-XiaoyiNeural",
        label: "晓伊",
        gender: "female"
      }),
      expect.objectContaining({
        id: "zh-CN-YunjianNeural",
        label: "云健",
        gender: "male"
      }),
      expect.objectContaining({
        id: "zh-CN-YunxiNeural",
        label: "云希",
        gender: "male"
      }),
      expect.objectContaining({
        id: "zh-CN-YunxiaNeural",
        label: "云夏",
        gender: "male"
      }),
      expect.objectContaining({
        id: defaultChineseVoiceId,
        label: "云扬",
        gender: "male"
      })
    ]);
  });
});
