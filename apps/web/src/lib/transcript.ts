import type { TranscriptSegment } from "../program";

export type Chapter = {
  index: number;
  title: string;
  startSeconds: number;
  durationSeconds: number;
};

const CHUNK_TARGET_LENGTH = 72;

/**
 * The stored transcript only carries estimated durations. Splitting long
 * paragraphs into smaller chunks keeps the "current script" panel close to the
 * sentence the listener is hearing right now.
 */
export function splitTranscriptChunk(text: string): string[] {
  const normalized = text.trim();

  if (!normalized) {
    return [];
  }

  if (normalized.length <= CHUNK_TARGET_LENGTH) {
    return [normalized];
  }

  const sentences =
    normalized.match(/[^。！？!?；;]+[。！？!?；;]?/g)?.map((item) => item.trim()).filter(Boolean) ??
    [normalized];

  const chunks: string[] = [];
  let currentChunk = "";

  for (const sentence of sentences) {
    const candidate = currentChunk ? `${currentChunk}${sentence}` : sentence;

    if (candidate.replace(/\s+/g, "").length > CHUNK_TARGET_LENGTH && currentChunk) {
      chunks.push(currentChunk.trim());
      currentChunk = sentence;
    } else {
      currentChunk = candidate;
    }
  }

  if (currentChunk) {
    chunks.push(currentChunk.trim());
  }

  return chunks.length > 0 ? chunks : [normalized];
}

export function expandTranscriptSegments(segments: TranscriptSegment[]): TranscriptSegment[] {
  let nextIndex = 0;

  return segments.flatMap((segment) => {
    const chunks = splitTranscriptChunk(segment.spokenText);

    if (chunks.length <= 1) {
      return [{ ...segment, index: nextIndex++ }];
    }

    const totalWeight = chunks.reduce(
      (sum, chunk) => sum + Math.max(1, chunk.replace(/\s+/g, "").length),
      0
    );

    return chunks.map((chunk) => {
      const weight = Math.max(1, chunk.replace(/\s+/g, "").length);

      return {
        ...segment,
        index: nextIndex++,
        spokenText: chunk,
        estimatedDurationSeconds: Math.max(
          2,
          Math.round((segment.estimatedDurationSeconds * weight) / totalWeight)
        )
      };
    });
  });
}

export function totalEstimatedDuration(segments: TranscriptSegment[]): number {
  return segments.reduce((sum, segment) => sum + segment.estimatedDurationSeconds, 0);
}

/**
 * The stored transcript timings are only estimated. Normalize the live audio
 * clock back into that estimated timeline so long MP3 files drift less.
 */
export function normalizePlaybackTime(
  currentTimeSeconds: number,
  actualDurationSeconds: number,
  segments: TranscriptSegment[]
): number {
  const estimated = totalEstimatedDuration(segments);

  if (actualDurationSeconds <= 0 || estimated <= 0) {
    return currentTimeSeconds;
  }

  return Math.min(estimated, (currentTimeSeconds * estimated) / actualDurationSeconds);
}

export function getActiveTranscriptSegment(
  segments: TranscriptSegment[],
  currentTimeSeconds: number,
  actualDurationSeconds: number
): TranscriptSegment | null {
  if (segments.length === 0) {
    return null;
  }

  const normalizedTimeSeconds = normalizePlaybackTime(
    currentTimeSeconds,
    actualDurationSeconds,
    segments
  );
  let elapsedSeconds = 0;

  for (const segment of segments) {
    elapsedSeconds += segment.estimatedDurationSeconds;

    if (normalizedTimeSeconds <= elapsedSeconds) {
      return segment;
    }
  }

  return segments[segments.length - 1] ?? null;
}

function toChapterTitle(segment: TranscriptSegment): string {
  const spoken = segment.spokenText.replace(/\s+/g, " ").trim();

  if (!spoken) {
    return `第 ${segment.index + 1} 段`;
  }

  const firstSentence = spoken.match(/^[^。！？!?；;]{1,24}/)?.[0]?.trim();

  return firstSentence && firstSentence.length > 0 ? firstSentence : spoken.slice(0, 24);
}

/**
 * Build chapter markers from the transcript segments. Start times are scaled
 * into the real audio duration when it is known, so a 15 minute MP3 whose
 * transcript estimate is 13 minutes still lands chapters in the right place.
 */
export function buildChapters(
  segments: TranscriptSegment[],
  actualDurationSeconds: number
): Chapter[] {
  if (segments.length === 0) {
    return [];
  }

  const estimated = totalEstimatedDuration(segments);
  const scale =
    actualDurationSeconds > 0 && estimated > 0 ? actualDurationSeconds / estimated : 1;
  const chapters: Chapter[] = [];
  let elapsed = 0;

  for (const segment of segments) {
    chapters.push({
      index: chapters.length,
      title: toChapterTitle(segment),
      startSeconds: Math.max(0, Math.round(elapsed * scale)),
      durationSeconds: Math.max(0, Math.round(segment.estimatedDurationSeconds * scale))
    });
    elapsed += segment.estimatedDurationSeconds;
  }

  return chapters;
}

export function getActiveChapterIndex(chapters: Chapter[], currentTimeSeconds: number): number {
  if (chapters.length === 0) {
    return -1;
  }

  for (let index = chapters.length - 1; index >= 0; index -= 1) {
    const chapter = chapters[index];

    if (chapter && currentTimeSeconds >= chapter.startSeconds) {
      return index;
    }
  }

  return 0;
}
