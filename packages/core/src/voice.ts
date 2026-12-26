export const defaultChineseVoiceId = "zh-CN-YunyangNeural";

// Edge also accepts locale variants such as zh-CN-liaoning-XiaobeiNeural.
// Do not turn arbitrary environment text into a voice name or expose it to clients.
function edgeName(value: string | undefined) {
  const id = typeof value === "string" ? value.trim() : "";
  return id.length <= 96 && /^[a-z]{2,3}-[A-Z]{2}-(?:[A-Za-z0-9]+-)?[A-Za-z0-9]+Neural$/.test(id) ? id : undefined;
}

export function resolveProgramVoice(saved: string | undefined, env: NodeJS.ProcessEnv = process.env) {
  if (env.TTS_PROVIDER?.trim().toLowerCase() === "deepseek") {
    if (saved === "stella" || saved === "tide") return saved;
    return env.DEEPSEEK_TTS_VOICE?.trim().toLowerCase() === "tide" ? "tide" : "stella";
  }
  const configured = edgeName(env.EDGE_TTS_VOICE);
  if (saved === "tide" || saved === "stella") {
    // A stale Mandarin task should not pick up a non-Chinese fallback.
    return configured?.startsWith("zh-") ? configured : defaultChineseVoiceId;
  }
  return edgeName(saved) ?? configured ?? defaultChineseVoiceId;
}

export type ChineseVoice = {
  id: string;
  label: string;
  gender: "male" | "female" | "unknown";
  styleHint: string;
};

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

export function chineseEdgeCatalog(env: NodeJS.ProcessEnv = process.env): readonly ChineseVoice[] {
  const id = edgeName(env.EDGE_TTS_VOICE);
  if (!id?.startsWith("zh-") || curatedChineseVoices.some(voice => voice.id === id)) return curatedChineseVoices;
  return [...curatedChineseVoices, {id, label:id, gender:"unknown", styleHint:"自定义中文音色，建议先试听"}];
}

// Settings and scheduled jobs use the same discoverable catalog. Low-level
// synthesis can still accept explicitly supplied non-Chinese Edge voices.
export function resolveChineseVoice(saved: string | undefined, env: NodeJS.ProcessEnv = process.env) {
  if (env.TTS_PROVIDER?.trim().toLowerCase() === "deepseek") return resolveProgramVoice(saved, env);
  const catalog = chineseEdgeCatalog(env);
  if (saved && catalog.some(voice => voice.id === saved)) return saved;
  const fallback = resolveProgramVoice(undefined, env);
  return catalog.some(voice => voice.id === fallback) ? fallback : defaultChineseVoiceId;
}
