import { describe, expect, it } from "vitest";

import {
  buildChapters,
  expandTranscriptSegments,
  getActiveChapterIndex,
  getActiveTranscriptSegment,
  normalizePlaybackTime,
  splitTranscriptChunk,
  totalEstimatedDuration
} from "./transcript";
import type { TranscriptSegment } from "../program";

const segment = (
  index: number,
  spokenText: string,
  estimatedDurationSeconds = 10
): TranscriptSegment => ({
  index,
  spokenText,
  sourceText: `source-${index}`,
  estimatedDurationSeconds
});

describe("transcript chunking", () => {
  it("keeps short sentences intact", () => {
    expect(splitTranscriptChunk("一句短话。")).toEqual(["一句短话。"]);
    expect(splitTranscriptChunk("   ")).toEqual([]);
  });

  it("splits long paragraphs on Chinese sentence punctuation", () => {
    const sentence = "这是一句用来测试切分的比较长的中文句子。";
    const chunks = splitTranscriptChunk(sentence.repeat(4));

    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.join("")).toBe(sentence.repeat(4));
  });

  it("re-indexes expanded segments and keeps the total duration", () => {
    const longText = "。".repeat(1) + "句子".repeat(40);
    const expanded = expandTranscriptSegments([segment(0, longText, 20), segment(1, "短句。", 5)]);

    expect(expanded.map((item) => item.index)).toEqual(
      Array.from({ length: expanded.length }, (_, index) => index)
    );
    expect(totalEstimatedDuration(expanded)).toBeLessThanOrEqual(25 + expanded.length + 5);
  });
});

describe("transcript timing", () => {
  it("normalizes the live clock into the estimated timeline", () => {
    const segments = [segment(0, "a", 100), segment(1, "b", 100)];

    expect(normalizePlaybackTime(300, 600, segments)).toBe(100);
    expect(normalizePlaybackTime(0, 0, segments)).toBe(0);
  });

  it("returns the segment that is playing right now", () => {
    const segments = [segment(0, "a", 100), segment(1, "b", 100), segment(2, "c", 100)];

    expect(getActiveTranscriptSegment(segments, 10, 300)?.index).toBe(0);
    expect(getActiveTranscriptSegment(segments, 150, 300)?.index).toBe(1);
    expect(getActiveTranscriptSegment(segments, 299, 300)?.index).toBe(2);
    expect(getActiveTranscriptSegment([], 10, 300)).toBeNull();
  });
});

describe("chapters", () => {
  it("builds scaled chapter markers from segments", () => {
    const segments = [segment(0, "开场白。", 100), segment(1, "第二个话题。", 100), segment(2, "收尾。", 100)];

    const chapters = buildChapters(segments, 600);

    expect(chapters).toHaveLength(3);
    expect(chapters.map((chapter) => chapter.startSeconds)).toEqual([0, 200, 400]);
    expect(chapters.map((chapter) => chapter.durationSeconds)).toEqual([200, 200, 200]);
    expect(chapters[1]?.title).toBe("第二个话题");
  });

  it("falls back to estimated timings when the audio duration is unknown", () => {
    const chapters = buildChapters([segment(0, "a", 100), segment(1, "b", 100)], 0);

    expect(chapters.map((chapter) => chapter.startSeconds)).toEqual([0, 100]);
  });

  it("finds the active chapter", () => {
    const chapters = buildChapters(
      [segment(0, "a", 100), segment(1, "b", 100), segment(2, "c", 100)],
      300
    );

    expect(getActiveChapterIndex(chapters, 0)).toBe(0);
    expect(getActiveChapterIndex(chapters, 150)).toBe(1);
    expect(getActiveChapterIndex(chapters, 999)).toBe(2);
    expect(getActiveChapterIndex([], 10)).toBe(-1);
  });
});
