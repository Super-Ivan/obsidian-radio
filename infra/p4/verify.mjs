import {readFileSync} from "node:fs";
import assert from "node:assert/strict";
const url="https://127.0.0.1:8443";
const request=(path,opts)=>fetch(url+path,opts);
const post=(body,cookie="")=>({method:"POST",headers:{"content-type":"application/json",cookie},body:JSON.stringify(body)});
const path="/settings/bridge";
assert.equal((await request(path)).status,401);
assert.equal((await request("/auth/login",post({password:"wrong"}))).status,401);
const auth=await request("/auth/login",post({password:readFileSync(process.argv.includes("--password-stdin")?0:"/private/password","utf8").trim()}));
assert.equal(auth.status,204);
const header=auth.headers.get("set-cookie")||"";
if(!header.includes("Secure")||!header.includes("HttpOnly")||!header.startsWith("__Host-radio-p4="))throw Error("Cookie constraints");
const cookie=header.split(";")[0];
const items=async()=>{const r=await request(path,{headers:{cookie}});assert.equal(r.status,200);return r.json()};
const action=process.argv[2];
if(action==="invite"){
 const res=await request(path,post({action:"invite",name:"内网示例笔记"},cookie));
 assert.equal(res.status,200);
 process.stdout.write((await res.json()).pair);
}else{
 const data=await items();
 const device=data.devices.find(d=>d.paired);
 assert.ok(device);
 assert.ok(data.items.every(i=>!i.allow_voice&&!i.allow_edit&&!i.produced));
 if(action==="deny"){
   const grant=await request(path,post({action:"permit",source:device.source,voice:true,edit:false},cookie));
   assert.equal(grant.status,200);
   assert.equal((await items()).devices.find(d=>d.source===device.source).voice,"edge");
   assert.equal((await request("/generate",post({mode:"interactive",deliveryId:data.items[0].event,consent:"edge"},cookie))).status,403);
   assert.equal((await request(path,post({action:"permit",source:device.source,voice:false,edit:false},cookie))).status,200);
 }
 assert.equal((await request("/settings/bridge/v1/events",post({},cookie))).status,400);
 for(const target of ["/generate","/media/voice-preview","/settings/editor/test","/settings/rss","/uploads"])
   assert.equal((await request(target,post({},cookie))).status,403);
 const health=await (await request("/health")).json();
 assert.equal(health.status,"ok");
 assert.deepEqual(health.queue,{queued:0,running:0});
 const check=data.items.find(i=>i.title==="离线验收随笔");
 console.log(JSON.stringify({healthy:true,auth:true,production:"blocked",devices:data.devices.length,items:data.items.length,version:check?.revision??0,event:check?.event??null,queue:health.queue}));
}
