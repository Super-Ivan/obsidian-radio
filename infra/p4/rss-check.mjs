// Run through docker compose exec -T radio node --input-type=module.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const base="https://127.0.0.1:8443";
const path=base+"/settings/rss";
const post=(payload,cookie="")=>({method:"POST",headers:{"content-type":"application/json",cookie},body:JSON.stringify(payload)});
const sample={action:"previewFile",xml:'<feed><entry><title>离线验收</title><content>虚构正文</content></entry></feed>'};
assert.equal((await fetch(path,post(sample))).status,401);
assert.equal((await fetch(path+"?view=drafts")).status,401);
const auth=await fetch(base+"/auth/login",post({password:readFileSync(process.argv.includes("--password-stdin")?0:"/private/password","utf8").trim()}));
assert.equal(auth.status,204);
const cookie=auth.headers.get("set-cookie").split(";")[0];
const drafts=async()=>await (await fetch(path+"?view=drafts",{headers:{cookie}})).json();
const before=await drafts();
assert.equal(before.manual,false);
const response=await fetch(path,post(sample,cookie));
assert.equal(response.status,200);
assert.equal(response.headers.get("cache-control"),"no-store");
const atom=await response.json();
assert.equal(atom.stories[0].text,"虚构正文");
assert.equal(atom.stories[0].summary,false);
const xml='<rss><channel><category>feedbridge-manual-v1:demo</category>'+Array.from({length:50},(_,i)=>
  '<item><guid>'+i+'</guid><category>feedbridge-v1:demo:'+i+':1:d:0:0</category><title>'+
  (i===0?'&lt;专题&gt;':i===1?'旅行 &amp;amp; 风景':'虚构选材 '+i)+'</title><description>节选</description></item>').join("")+'</channel></rss>';
const rss=await (await fetch(path,post({action:"previewFile",xml},cookie))).json();
assert.equal(rss.total,50);
assert.equal(rss.stories.length,25);
assert.equal(rss.stories[0].title,"<专题>");
assert.equal(rss.stories[1].title,"旅行 &amp; 风景");
assert(rss.stories.every(s=>s.bridge && s.summary));
assert.equal((await fetch(path,post({action:"previewFile",xml:"<!DOCTYPE rss><rss/>"},cookie))).status,400);
assert.equal((await fetch(path,post({action:"refresh",url:"https://example.invalid/feed.xml"},cookie))).status,403);
assert.equal((await fetch(base+"/generate",post({},cookie))).status,403);
assert.deepEqual(await drafts(),before);
assert.deepEqual((await (await fetch(base+"/health")).json()).queue,{queued:0,running:0});
console.log("unauthenticated=401 Atom=200 RSS=50/25 literalTitles=ok DTD=400 refresh=403 generation=403 drafts=unchanged queue=0");
