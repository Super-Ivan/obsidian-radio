import {readFileSync} from "node:fs";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
const base="https://127.0.0.1:8443";
const login=await fetch(base+"/auth/login",{method:"POST",headers:{"content-type":"application/json"},
  body:JSON.stringify({password:readFileSync(process.argv.includes("--password-stdin")?0:"/private/password","utf8").trim()})});
assert.equal(login.status,204);
const cookie=login.headers.get("set-cookie").split(";")[0];
const get=(path,headers={})=>fetch(base+path,{headers:{cookie,...headers}});
const programs=await (await get("/programs?view=all&fields=summary")).json();
const samples=JSON.parse(readFileSync(new URL("./audio/manifest.json",import.meta.url),"utf8"));
assert.equal(programs.length,4);
for(const sample of samples){
 const file="/media/audio/"+sample.file;
 const program=programs.find(p=>p.audioUrl===file);
 const transcript="/programs/"+program.id+"/transcript";
 assert.equal((await fetch(base+file)).status,401);
 assert.equal((await fetch(base+transcript)).status,401);
 assert.equal((await (await get(transcript)).json()).transcript.fullScript,sample.body);
 const r=await get(file);
 assert.equal(r.status,200);
 assert.equal(r.headers.get("content-type").split(";")[0],"audio/mpeg");
 const bytes=Buffer.from(await r.arrayBuffer());
 assert.equal(createHash("sha256").update(bytes).digest("hex"),sample.sha);
 const tail=await get(file,{range:"bytes=-48"});
 assert.equal(tail.status,206);
 assert.ok(Buffer.from(await tail.arrayBuffer()).equals(bytes.subarray(-48)));
 assert.equal((await get(file,{range:"bytes=0-1"})).status,206);
 assert.equal((await get(file,{range:"bytes=99999999-"})).status,416);
 console.log(sample.file,program.id,sample.duration,bytes.length,"401/200/206/416 transcript+sha OK");
}
