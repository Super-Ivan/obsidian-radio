const WORDS_PER_MINUTE = 220;
const CHINESE_CHARS_PER_MINUTE = 330;

const countWesternWords = (plainText: string) =>
  plainText
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .length;

const countChineseChars = (plainText: string) => {
  const matches = plainText.match(/[\u3400-\u9fff]/g);
  return matches?.length ?? 0;
};

export const estimateListenMinutes = (plainText: string) => {
  const westernMinutes = countWesternWords(plainText) / WORDS_PER_MINUTE;
  const chineseMinutes = countChineseChars(plainText) / CHINESE_CHARS_PER_MINUTE;
  const minutes = westernMinutes + chineseMinutes;

  return Math.max(1, Math.ceil(minutes));
};
