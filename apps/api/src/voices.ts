import { resolveTtsProvider } from "./runtime";

import { chineseEdgeCatalog, resolveChineseVoice, type ChineseVoice } from "@obsidian-radio/core/src/voice";

export { defaultChineseVoiceId, type ChineseVoice } from "@obsidian-radio/core/src/voice";

const deepSeekVoices: ChineseVoice[] = [
  { id: "tide", label: "暗潮", gender: "male", styleHint: "男声 · 试听低音和句尾的停顿" },
  { id: "stella", label: "海星", gender: "female", styleHint: "女声 · 试听问句和转折的起伏" }
];

const catalog = () => resolveTtsProvider() === "deepseek" ? deepSeekVoices : chineseEdgeCatalog();

export const resolveDefaultVoice = resolveChineseVoice;

export const listChineseVoices = () => catalog().map((voice) => ({ ...voice }));

export const getChineseVoiceById = (voiceId: string) =>
  catalog().find((voice) => voice.id === voiceId) ?? null;
