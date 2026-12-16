export type TtsProvider = "deepseek" | "edge";

export const DEFAULT_BODY_LIMIT = 20 * 1024 * 1024;

/** TTS_PROVIDER is the single switch shared with the worker; unknown values fall back to edge. */
export const resolveTtsProvider = (): TtsProvider =>
  process.env.TTS_PROVIDER?.trim().toLowerCase() === "deepseek" ? "deepseek" : "edge";

export const resolveBuildSha = () => process.env.GIT_SHA?.trim() || "dev";
