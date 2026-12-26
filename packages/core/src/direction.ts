import { pronunciation } from "./pronunciation";
export { pronunciation };
export type Direction = "story" | "brief" | "calm";
export type Cue = {
  text: string;
  phase: "open" | "body" | "close";
  turn?: true;
  rate: string;
  volume: string;
  pauseMs: number;
};

const profiles = {
  story: { open: -4, body: 1, close: -7, breath: 160, paragraph: 360 },
  brief: { open: 2, body: 6, close: -2, breath: 80, paragraph: 220 },
  calm: { open: -6, body: -4, close: -9, breath: 230, paragraph: 470 }
};

export function isDirection(value: unknown): value is Direction {
  return value === "story" || value === "brief" || value === "calm";
}

const percent = (value: number) => (value >= 0 ? "+" : "") + value + "%";

export function planDirection(text: string, direction: Direction): Cue[] {
  const p = profiles[direction];
  const pieces: {text:string; end:boolean}[] = [];
  for (const paragraph of text.split(/\r?\n+/)) {
    const sentences = paragraph.trim().match(/[^。！？!?]+[。！？!?]*[”’」』]*|[。！？!?]+/gu) ?? [];
    let chunk = "";
    for (const sentence of sentences) {
      // Keep grouped numbers intact until pronunciation() has seen both sides.
      const parts = sentence.length > 180 ? sentence.split(/(?<=[，；、])(?!(?<=\p{N}，)\p{N})/u) : [sentence];
      for (const part of parts) {
        if (chunk && chunk.length + part.length > 120) {
          pieces.push({text:chunk.trim(),end:false});
          chunk = "";
        }
        chunk += part;
        if (chunk.length >= 70 || (!pieces.length && /[。！？!?]/.test(chunk))) {
          pieces.push({text:chunk.trim(),end:false});
          chunk = "";
        }
      }
    }
    if (chunk.trim()) pieces.push({text:chunk.trim(),end:true});
    else if (pieces.length) pieces[pieces.length-1].end=true;
  }
  // Reserve the opening and final line. Coalesce lists and hard-wrapped notes.
  const grouped: typeof pieces = [];
  for (const [i,piece] of pieces.entries()) {
    if (!piece.text) continue;
    const last = grouped.at(-1);
    if (grouped.length>1 && i<pieces.length-1 && last && last.text.length<38 && last.text.length+piece.text.length<112) {
      const join = last.end && !/[，,、。？！!?；;：:…][”’」』]*$/u.test(last.text) ? "，" : "";
      last.text += join + piece.text;
      last.end = piece.end;
    } else grouped.push(piece);
  }
  // Give one short reversal its own breath, even when it followed a
  // coalesced paragraph. Never multiply requests for repeated conjunctions.
  let turn = -1;
  if (direction === "story") {
    for (let i=1; i<grouped.length; i++) {
      const part=grouped[i];
      const pivot=/(?:^|(?<=[。！？!?]))\s*(?:不过|然而|可是|但是|没想到|直到这时)[，,]/u.exec(part.text);
      if (!pivot) continue;
      const line=part.text.slice(pivot.index).trim();
      // A short standalone reversal may have absorbed the next paragraph.
      // Recover just its first sentence and spend at most one extra cue.
      if (line.length>72 && pivot.index===0) {
        const first = /^[^。！？!?]+[。！？!?]+[”’」』]*/u.exec(line)?.[0];
        if (first && first.length>=7 && first.length<=72) {
          grouped.splice(i,1,{text:first,end:true},{text:line.slice(first.length).trim(),end:part.end});
          turn=i;
          break;
        }
      }
      if (line.length<7 || line.length>72) continue;
      const lead=part.text.slice(0,pivot.index).trim();
      if (lead) grouped.splice(i,1,{text:lead,end:true},{text:line,end:part.end});
      turn=lead?i+1:i;
      break;
    }
  }
  return grouped.map(({text,end},i) => {
    const phase = i===0 ? "open" : i===grouped.length-1 ? "close" : "body";
    const focus = /[？?！!]|关键|注意|但是|不过|重要/.test(text);
    const dense = /\d|[A-Z]{2}/.test(text);
    const ease = phase==="body" ? (focus ? 4 : dense ? 3 : i%4===0 ? 2 : 0) : 0;
    return {
      text: pronunciation(text),
      phase,
      ...(i===turn ? {turn:true as const} : {}),
      rate: percent(i===turn ? -12 : p[phase]-ease),
      volume: percent(i===turn ? -9 : phase==="close" ? -3 : focus || phase==="open" ? 4 : 0),
      pauseMs: i===grouped.length-1 ? 0 : i===turn ? 620 :
        i+1===turn ? 490 : end || phase==="open" ? p.paragraph : p.breath
    };
  });
}
