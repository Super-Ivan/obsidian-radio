import { flattenSegments } from "./program-composer";
import type {
  LlmProvider,
  ProgramNote,
  ProgramSegment,
  TtsProvider
} from "./providers";

export type RunProgramPipelineInput = {
  notes: ProgramNote[];
  llm: LlmProvider;
  tts: TtsProvider;
};

export type ProgramPipelineResult = {
  title: string;
  summary: string;
  scriptText: string;
  segments: ProgramSegment[];
  audioPath: string;
  durationSeconds: number;
};

export const runProgramPipeline = async (
  input: RunProgramPipelineInput
): Promise<ProgramPipelineResult> => {
  const composed = await input.llm.composeProgram({ notes: input.notes });
  const scriptText = flattenSegments(composed.segments);
  const audio = await input.tts.synthesize({
    scriptText,
    title: composed.title
  });

  return {
    title: composed.title,
    summary: composed.summary,
    scriptText,
    segments: composed.segments,
    audioPath: audio.audioPath,
    durationSeconds: audio.durationSeconds
  };
};
