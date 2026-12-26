import { splitIntoBatches } from "./deepseek";
import { planDirection, type Direction, type Cue } from "./direction";

type Batch = Cue & { turnMerged?: true };

function join(parts: Cue[]): Batch {
  if (parts.length === 1) return parts[0];
  // One PCM response gets one set of controls. Weight the ordinary lines by
  // their spoken length, never applying a reversal's accent to a whole batch.
  let weight = 0, rate = 0, volume = 0;
  for (const cue of parts) {
    if (cue.turn) continue;
    const n = cue.text.replace(/\s+/gu, "").length;
    weight += n;
    rate += n * parseFloat(cue.rate);
    volume += n * parseFloat(cue.volume);
  }
  const percent = (total: number) => {
    const value = Math.round(total / weight);
    return (value >= 0 ? "+" : "") + value + "%";
  };
  return {
    phase: parts[0].phase,
    text: parts.map(c => c.text).join("\n\n"),
    rate: percent(rate),
    volume: percent(volume),
    pauseMs: parts.at(-1)!.pauseMs,
    ...(parts.some(c => c.turn) ? {turnMerged: true as const} : {})
  };
}

// Preserve provider-sized body batches. A single short reversal may split one
// batch into two; never slow down a whole chapter to accent a single line.
export function directedBatches(text: string, direction: Direction): Batch[] {
  const cues = planDirection(text, direction).flatMap(cue => {
    const pieces = splitIntoBatches([cue.text]);
    return pieces.map((text,i) => ({
      ...cue, text, pauseMs:i+1===pieces.length ? cue.pauseMs : 240
    }));
  });
  if (cues.length <= 2) return cues;
  const body = cues.slice(1, -1);
  const batches = splitIntoBatches(body.map(cue => cue.text));
  let index=0;
  const grouped = batches.flatMap(batch => {
    const parts: Cue[]=[];
    let size=0;
    while(size<batch.length && index<body.length){
      const cue=body[index++];
      size+=cue.text.length+(parts.length?2:0);
      parts.push(cue);
    }
    if(size!==batch.length)throw Error("声音分组与正文不一致");
    const pivot=parts.findIndex(part=>part.turn);
    if(pivot<0 || parts.length===1)return [join(parts)];
    if(pivot===0)return [parts[0],join(parts.slice(1))];
    if(pivot===parts.length-1)return [join(parts.slice(0,pivot)),parts[pivot]];
    // A mid-chapter turn would require two extra requests. Keep the words
    // intact and allow the provider to voice the paragraph break instead.
    return [join(parts)];
  });
  return [cues[0], ...grouped, cues.at(-1)!];
}
