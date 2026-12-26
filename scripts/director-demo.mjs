// Windows-only offline audition. No user input, credentials, API, server or network.
import {execFileSync} from "node:child_process";
import {existsSync,mkdirSync,mkdtempSync,renameSync,rmSync,writeFileSync,readFileSync} from "node:fs";
import {resolve,join,dirname} from "node:path";
import {auditionText} from "../packages/core/src/audition.ts";
import {planDirection} from "../apps/worker/src/tts/direction.ts";
import {renderProgramAudio} from "../apps/worker/src/tts/audio-post.ts";

const base=resolve(".local/director-v2");
const destination=existsSync(base) ? base+"-"+Date.now() : base;
mkdirSync(dirname(base),{recursive:true});
const dir=mkdtempSync(join(dirname(base),".short-"));
try {
const rows=[];
for (const mode of ["plain","story","brief","calm"]){
  const cues=mode==="plain"?undefined:planDirection(auditionText,mode);
  const lines=cues?.map(c=>c.text)??[auditionText];
  writeFileSync(join(dir,"lines.json"), JSON.stringify(lines));
  execFileSync("powershell.exe",["-NoProfile","-NonInteractive","-Command",`
    $ErrorActionPreference="Stop"
    Add-Type -AssemblyName System.Speech
    $s=New-Object System.Speech.Synthesis.SpeechSynthesizer
    $s.SelectVoice("Microsoft Huihui Desktop")
    $i=0
    try {
      foreach($line in (Get-Content lines.json -Raw -Encoding utf8 | ConvertFrom-Json)){
        $s.SetOutputToWaveFile((Join-Path $PWD "$i.wav"))
        $s.Speak($line)
        $s.SetOutputToNull()
        $i++
      }
    } finally {$s.Dispose()}
  `],{cwd:dir});
  const pcmChunks=lines.map((_,i)=>{
    const wav=join(dir,i+".wav"), pcm=join(dir,i+".pcm");
    execFileSync("ffmpeg",["-v","error","-i",wav,"-ac","1","-ar","24000","-f","s16le",pcm]);
    const samples=readFileSync(pcm);
    rmSync(wav);rmSync(pcm);
    return samples;
  });
  const outputPath=join(dir,mode+".mp3");
  const {loudness,fallback}=await renderProgramAudio({pcmChunks,cues,outputPath});
  const seconds=Number(execFileSync("ffprobe",["-v","error","-show_entries","format=duration","-of","csv=p=0",outputPath]));
  if(fallback)console.warn(mode,fallback);
  rows.push({mode,fallback,seconds:+seconds.toFixed(2),...loudness,cues});
}
console.table(rows.map(({cues,...r})=>r));
const report=JSON.stringify({auditionText,rows},null,2);
writeFileSync(join(dir,"report.json"),report);
const page=readFileSync(new URL("./director-listen.html",import.meta.url),"utf8");
writeFileSync(join(dir,"listen.html"),page.replace("__REPORT__",report.replaceAll("<","\\u003c")));
rmSync(join(dir,"lines.json"));
renameSync(dir,destination);
console.log(join(destination,"listen.html"));
} finally {
  if(existsSync(dir)) rmSync(dir,{recursive:true,force:true});
}
