import { useEffect, useState } from "react";

import type { ProgramRecord, ProgramTranscript } from "../program";
import { api } from "./api";

type Result = { key: string; transcript: ProgramTranscript | null; failed: boolean };

export function useProgramTranscript(program: ProgramRecord | null) {
  const [result, setResult] = useState<Result | null>(null);
  const [attempt, setAttempt] = useState(0);
  const id = program?.transcriptDeferred && program.status === "ready" ? program.id : null;
  const key = JSON.stringify([id, program?.updatedAt, attempt]);

  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    const { signal } = controller;
    void api.getTranscript(id, signal).then(
      ({ transcript }) => {
        if (!signal.aborted) setResult({ key, transcript, failed: false });
      },
      () => {
        if (!signal.aborted) setResult({ key, transcript: null, failed: true });
      }
    );
    return () => controller.abort();
  }, [id, key]);

  const current = id && result?.key === key ? result : null;
  return {
    transcript: current?.transcript ?? program?.transcript,
    failed: current?.failed ?? false,
    retry: () => setAttempt((value) => value + 1)
  };
}
