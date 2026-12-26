// Local casting for a fixed original story. No server, API, vault or model download.
import {execFileSync} from "node:child_process";
import {existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync} from "node:fs";
import {dirname, join, resolve} from "node:path";
import {fileURLToPath, pathToFileURL} from "node:url";
import {planDirection} from "../../packages/core/src/direction.ts";
import {renderProgramAudio} from "../../apps/worker/src/tts/audio-post.ts";

const here = dirname(fileURLToPath(import.meta.url));
const voices = [29, 63];
export const cues = planDirection(readFileSync(join(here,"blue-chair.txt"), "utf8").trim(), "story");

export async function encodePair(folder, destination) {
  if (existsSync(destination)) throw Error("先指定一个尚不存在的输出目录，保留上次试听。");
  mkdirSync(dirname(destination), {recursive:true});
  const tmp = mkdtempSync(join(dirname(destination), ".listening-"));
  try {
    const tracks = [];
    for (const sid of voices) {
      const pcmChunks = cues.map((cue,i) => readFileSync(join(folder, sid+"-"+i+".pcm")));
      const file = "voice-"+tracks.length+".mp3";
      const outputPath = join(tmp, file);
      const {cueStartsMs, loudness, fallback} = await renderProgramAudio({pcmChunks, cues, outputPath});
      const seconds = Number(execFileSync("ffprobe", ["-v","error","-show_entries","format=duration",
        "-of","csv=p=0",outputPath]));
      if (!Number.isFinite(seconds) || seconds < 300 || cueStartsMs.length !== cues.length ||
          cueStartsMs.at(-1) >= seconds * 1000) throw Error("未生成完整的五分钟长稿");
      const track = {sid, file, seconds, starts:cueStartsMs, loudness, fallback};
      console.log(sid,seconds,loudness,fallback ?? "");
      tracks.push(track);
    }
    const data = {lines:cues.map(c=>c.text), pivot:cues.findIndex(c=>c.turn), tracks};
    if (data.pivot < 1) throw Error("原稿缺少故事转折");
    const html = readFileSync(join(here, "player.html"), "utf8");
    const report = JSON.stringify(data);
    writeFileSync(join(tmp, "index.html"), html.replace("__CASTING__", ()=>report.replaceAll("<","\\u003c")));
    writeFileSync(join(tmp, "timings.json"), report);
    renameSync(tmp,destination);
  } finally {
    if (existsSync(tmp)) rmSync(tmp,{recursive:true,force:true});
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [model,output="output/blue-chair",jobs="2"] = process.argv.slice(2);
  if (!model || !/^[1-6]$/.test(jobs)) throw Error("参数为本机模型目录、可选的新输出目录和进程数（1 到 6）");
  const destination = resolve(output);
  if (existsSync(destination)) throw Error("输出目录已存在，请换一个新目录");
  for (const bin of ["ffmpeg","ffprobe"]) execFileSync(bin,["-version"]);
  mkdirSync(dirname(destination),{recursive:true});
  const tmp = mkdtempSync(join(dirname(destination), ".casting-"));
  try {
    execFileSync("python",["-B",join(here,"kokoro.py"),resolve(model),jobs],{
      cwd:tmp,stdio:["pipe","inherit","inherit"],
      input:JSON.stringify({voices,lines:cues.map(c=>c.text)})
    });
    await encodePair(tmp,destination);
  } finally {
    rmSync(tmp,{recursive:true,force:true});
  }
}
