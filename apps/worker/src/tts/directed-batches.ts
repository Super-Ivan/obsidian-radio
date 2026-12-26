import { splitIntoBatches } from "./deepseek";
import { planDirection, type Direction, type Cue } from "./direction";

// Preserve provider-sized body batches. A single short reversal may split one
// batch into two; never slow down a whole chapter to accent a single line.
export function directedBatches(text: string, direction: Direction): Cue[] {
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
    const join=(list:Cue[])=>({
      ...(list.find(part=>!part.turn)??list[0]),
      text:list.map(c=>c.text).join("\n\n"),
      pauseMs:list.at(-1)!.pauseMs
    });
    if(pivot<0 || parts.length===1)return [join(parts)];
    if(pivot===0)return [parts[0],join(parts.slice(1))];
    if(pivot===parts.length-1)return [join(parts.slice(0,pivot)),parts[pivot]];
    // A mid-chapter turn would require two extra requests. Keep the words
    // intact and allow the provider to voice the paragraph break instead.
    return [join(parts)];
  });
  return [cues[0], ...grouped, cues.at(-1)!];
}
