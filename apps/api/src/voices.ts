import { resolveTtsProvider } from "./runtime";

export type ChineseVoice = {
  id: string;
  label: string;
  gender: "male" | "female";
  styleHint: string;
};

export const defaultChineseVoiceId = "zh-CN-YunyangNeural";

const curatedChineseVoices: ChineseVoice[] = [
  {
    id: "zh-CN-XiaoxiaoNeural",
    label: "晓晓",
    gender: "female",
    styleHint: "温暖、适合叙述"
  },
  {
    id: "zh-CN-XiaoyiNeural",
    label: "晓伊",
    gender: "female",
    styleHint: "轻快、明亮"
  },
  {
    id: "zh-CN-YunjianNeural",
    label: "云健",
    gender: "male",
    styleHint: "有力、偏纪录片和运动解说"
  },
  {
    id: "zh-CN-YunxiNeural",
    label: "云希",
    gender: "male",
    styleHint: "温和、活泼"
  },
  {
    id: "zh-CN-YunxiaNeural",
    label: "云夏",
    gender: "male",
    styleHint: "年轻、明亮"
  },
  {
    id: "zh-CN-YunyangNeural",
    label: "云扬",
    gender: "male",
    styleHint: "新闻感、专业、稳定"
  }
];

const deepSeekVoices: ChineseVoice[] = [
  { id: "tide", label: "暗潮", gender: "male", styleHint: "男声 · 试听低音和句尾的停顿" },
  { id: "stella", label: "海星", gender: "female", styleHint: "女声 · 试听问句和转折的起伏" }
];

const catalog = () => resolveTtsProvider() === "deepseek" ? deepSeekVoices : curatedChineseVoices;

export const resolveDefaultVoice = (saved: string) => {
  if (catalog().some((voice) => voice.id === saved)) return saved;
  if (resolveTtsProvider() === "deepseek") {
    return process.env.DEEPSEEK_TTS_VOICE?.trim().toLowerCase() === "tide" ? "tide" : "stella";
  }
  return defaultChineseVoiceId;
};

export const listChineseVoices = () => catalog().map((voice) => ({ ...voice }));

export const getChineseVoiceById = (voiceId: string) =>
  catalog().find((voice) => voice.id === voiceId) ?? null;
