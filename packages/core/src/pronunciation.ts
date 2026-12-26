const digits = (text: string) => text.replace(/\d/g, d => "零一二三四五六七八九"[Number(d)]);

// A partial conversion can change the value. Leave grouped numbers, signs,
// versions, dates with separators and ranges to the provider.
const numericPrefix = /[\p{N}A-Za-z_.．+＋−\-－±–—~～/%％#￥¥$]/u;
const numericSuffix = /^(?:[\p{N}A-Za-z_%％+＋−\-－±–—~～/]|[.．,，:：]\p{N})/u;
const measure = /^(?:公里|千米|厘米|毫米|米|公斤|千克|毫克|克|毫升|升|小时|分钟|秒|度|元|万元|亿元|万|亿|倍)/;
const spoken = /(?:19|20)\d{2}年|(?:0|[1-9]\d{0,2})(?:\.\d+)?[%％]|(?:0|[1-9]\d{0,2})\.\d+/g;

function validYearContext(year: string, rest: string): boolean {
  if (!/^\d/.test(rest)) return true;
  const date = /^(\d{1,2})月(?:(\d{1,2})[日号])?(?!\d)/.exec(rest);
  if (!date) return false;
  const month = Number(date[1]);
  if (month < 1 || month > 12) return false;
  if (!date[2]) return true;
  const day = Number(date[2]);
  return day >= 1 && day <= new Date(Date.UTC(Number(year), month, 0)).getUTCDate();
}

// Only for speech. Keep the original transcript, URLs and identifiers intact.
export function pronunciation(text: string): string {
  return text.replace(/[^\s，。！？；]+/g, (token, offset: number) => {
    if (/https?:\/\/|@/i.test(token)) return token;
    return token.replace(spoken, (raw: string, i: number) => {
      const start = offset + i;
      const prev = text[start - 1] ?? "";
      const rest = token.slice(i + raw.length);
      if (numericPrefix.test(prev)) return raw;
      if (/[,，:：]/.test(prev) && /\p{N}/u.test(text[start - 2] ?? "")) return raw;
      if (i === 0 && /[\p{N}+＋−\-－±]\s+$/u.test(text.slice(Math.max(0, offset - 16), offset))) return raw;
      if (raw.endsWith("年")) {
        const year = raw.slice(0, -1);
        return validYearContext(year, rest) ? digits(year) + "年" : raw;
      }
      if (numericSuffix.test(rest)) return raw;
      const percent = /[%％]$/.test(raw);
      if (!percent && !measure.test(rest)) return raw;
      const [whole, fraction] = (percent ? raw.slice(0, -1) : raw).split(".");
      return (percent ? "百分之" : "") + whole + (fraction ? "点" + digits(fraction) : "");
    }).replace(/(?<![A-Za-z0-9_.-])(RSS|AI|API|NAS)(?![A-Za-z0-9_.-])/g, s => [...s].join(" "));
  });
}
