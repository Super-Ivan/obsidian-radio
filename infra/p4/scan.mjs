import {readFileSync,writeFileSync,renameSync,existsSync,unlinkSync} from "node:fs";
import {openBridge} from "./collector.mjs";
process.umask(0o077);
const b=openBridge("/state/inbox");
const ticket="/state/pair";
async function loop(){
  try{
    if(existsSync(ticket)){
      await b.pair("https://radio:8443/settings/bridge/v1",readFileSync(ticket,"utf8").trim());
      unlinkSync(ticket);
    }
    const count=b.scan({root:"/samples",folders:["Guides","Tests"],allowVoice:false,allowEdit:false});
    const queue=await b.send();
    const state={time:Date.now(),count,pending:queue.length,failed:queue.filter(x=>x.error).length};
    writeFileSync("/state/last.tmp",JSON.stringify(state));
    renameSync("/state/last.tmp","/state/last.json");
  }catch{console.error("Scan failed. Check scope, pairing and state.");}
  setTimeout(loop,5000);
}
await loop();
