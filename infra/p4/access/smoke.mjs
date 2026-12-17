import {readFileSync} from "node:fs";
import assert from "node:assert/strict";
import {siteOrigin} from "./access.mjs";
const base="https://127.0.0.1:8443",origin=siteOrigin(process.env);
const password=readFileSync("/private/password","utf8").trim();
const post=(body,cookie="",site=origin)=>({method:"POST",headers:{cookie,origin:site,"content-type":"application/json"},body:JSON.stringify(body)});
const url=base+"/auth/login";
assert.equal((await fetch(url,post({},"","https://other.invalid"))).status,403);
const r=await fetch(url,post({password,remember:true}));
assert.equal(r.status,204);
const raw=r.headers.get("set-cookie");
assert.ok(raw.includes("Max-Age=7776000")&&raw.includes("Secure")&&raw.includes("HttpOnly"));
const cookie=raw.split(";")[0];
for(const path of ["/auth/session","/settings/certificate","/sender/","/sender/ui.js"]){
 const response=await fetch(base+path,{headers:{cookie}});
 assert.equal(response.status,200);await response.body.cancel();
}
assert.equal((await fetch(base+"/auth/logout",post({},cookie))).status,204);
assert.equal((await fetch(base+"/auth/session",{headers:{cookie}})).status,401);
console.log("90-day session, certificate, sender UI, Origin and single logout OK");
