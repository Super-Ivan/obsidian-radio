import {test} from "node:test";
import assert from "node:assert/strict";
import {randomBytes} from "node:crypto";
import {mkdtempSync,writeFileSync,readFileSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {access} from "./access.mjs";
test("expiry, secret storage, distinct tokens and rate limits",async()=>{
 const file=join(mkdtempSync(join(tmpdir(),"p4-test-")),"db");
 writeFileSync(file,JSON.stringify({v:1,credential:null,sessions:[]}),{mode:0o600});
 let now=1000;
 const origin="https://localhost",initial=randomBytes(32).toString("hex");
 const guard=access({file,origin,initial,internal:"inside",now:()=>now});
 const request=(cookie,password)=>({method:"POST",headers:{cookie,origin,"content-type":"application/json"},async *[Symbol.asyncIterator](){yield Buffer.from(JSON.stringify({password,remember:cookie==="keep"}))}});
 async function login(mode,pass=initial){
   const out={setHeader(k,v){this.cookie=v},writeHead(s){this.status=s},end(){}};
   await guard.handle(request(mode,pass),out,"/auth/login","");
   return out;
 }
 const check=cookie=>{const r=request(cookie.split(";")[0]);guard.identify(r);return r.headers.cookie==="inside"};
 const a=await login("keep"),b=await login("");
 assert.ok(check(a.cookie)&&check(b.cookie)&&!b.cookie.includes("Max-Age")&&a.cookie.includes("Max-Age=7776000"));
 assert.ok(!readFileSync(file,"utf8").includes(a.cookie.split(";")[0].split("=")[1]));
 now+=14400000;
 assert.ok(!check(b.cookie)&&check(a.cookie));
 now+=7776000000-14400000;
 assert.ok(!check(a.cookie));
 for(let i=0;i<20;i++)assert.equal((await login("","bad")).status,401);
 assert.equal((await login("")).status,429);
 now+=60001;
 assert.equal((await login("")).status,204);
});
