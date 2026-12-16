import type { ProgramSegment } from "./providers";

export const flattenSegments = (segments: ProgramSegment[]) =>
  segments.map((segment) => segment.text).join("\n\n");
