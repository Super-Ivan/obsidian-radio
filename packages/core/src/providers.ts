export type ProgramNote = {
  id: string;
  title: string;
  plainText: string;
};

export type ProgramSegment = {
  type: "host_intro" | "note_body" | "transition" | "host_outro";
  text: string;
};

export type ComposedProgram = {
  title: string;
  summary: string;
  segments: ProgramSegment[];
};

export type SynthesizedProgramAudio = {
  audioPath: string;
  durationSeconds: number;
};

export type LlmProvider = {
  composeProgram(input: { notes: ProgramNote[] }): Promise<ComposedProgram>;
};

export type TtsProvider = {
  synthesize(input: {
    scriptText: string;
    title: string;
  }): Promise<SynthesizedProgramAudio>;
};
