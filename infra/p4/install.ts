import Database from "better-sqlite3";
import {createDatabaseClient,createRepositories} from "@obsidian-radio/db/src/index";
import {createHash} from "node:crypto";
import {readFileSync,mkdirSync,writeFileSync,renameSync} from "node:fs";
import {join} from "node:path";
process.umask(0o077);
const data=process.env.P4_LOCAL_ROOT?join(process.env.P4_LOCAL_ROOT,"data"):"/data";
const db=new Database(join(data,"radio.sqlite"));
const repo=createRepositories(createDatabaseClient(db));
const ownerId="p4-demo";
const manifest=JSON.parse(readFileSync(new URL("./audio/manifest.json",import.meta.url),"utf8"));
if(manifest.length!==4)throw Error("Incomplete sample set");
const existing=await repo.programs.listByOwner(ownerId);
mkdirSync(join(data,"storage/audio"),{recursive:true});
for(const [idx,it] of [...manifest].reverse().entries()){
  if(it.file!=="guide-"+(3-idx)+".mp3")throw Error("Unknown file");
  const bytes=readFileSync(new URL("./audio/"+it.file,import.meta.url));
  if(createHash("sha256").update(bytes).digest("hex")!==it.sha)throw Error("Bad hash");
  const file=join(data,"storage/audio",it.file);
  writeFileSync(file+".new",bytes);
  renameSync(file+".new",file);
  const audioUrl="/media/audio/"+it.file;
  const paragraphs=it.body.split(/\n+/).filter(Boolean);
  const total=paragraphs.join("").length;
  const title=it.title;
  const summary=(it.voice.endsWith("Kangkang")?"康康 · 男声":"瑶瑶 · 女声")+" · 约 "+Math.round(it.duration)+" 秒 · "+paragraphs[1].split("。")[0]+"。";
  const transcript={sourceTitle:title,fullScript:it.body,segments:paragraphs.map((spokenText:string,index:number)=>({
    index,spokenText,sourceText:spokenText,estimatedDurationSeconds:it.duration*spokenText.length/total
  }))};
  const old=existing.find(p=>p.audioUrl===audioUrl);
  if(!old) await repo.programs.create({ownerId,mode:"interactive",title,summary,status:"ready",audioUrl,transcript});
  else if(old.transcript?.fullScript!==it.body || old.summary!==summary)
    await repo.programs.update({...old,title,summary,transcript});
}
console.log("ready samples",(await repo.programs.listByOwner(ownerId)).length);
db.close();
