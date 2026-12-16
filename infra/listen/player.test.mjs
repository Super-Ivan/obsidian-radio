import {test} from "node:test";
import assert from "node:assert/strict";
import {createServer,request} from "node:http";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {execFileSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {player} from "./server.mjs";

test("read-only prefix, browser session, MP3 seek and revocation",async t=>{
  const dir=mkdtempSync(join(tmpdir(),"radio-test-"));
  const file=join(dir,"access.sha256"),origin="https://hub.example.com";
  const grant=action=>execFileSync(process.execPath,[fileURLToPath(new URL("./grant.mjs",import.meta.url)),action,file],{encoding:"utf8"}).trim();
  let now=Date.now();
  const server=createServer(player({origin,file,now:()=>now}));
  t.after(()=>{server.close();rmSync(dir,{recursive:true,force:true})});
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  function call(path,method="GET",extra={},data=""){
    return new Promise((resolve,reject)=>{
      const req=request({hostname:"127.0.0.1",port:server.address().port,path,method,
        headers:{host:"hub.example.com",...extra}},res=>{
        const parts=[];
        res.on("data",chunk=>parts.push(chunk));
        res.on("end",()=>resolve({status:res.statusCode,headers:res.headers,body:Buffer.concat(parts)}));
      });
      req.on("error",reject);
      req.end(data);
    });
  }
  const list="/radio/programs",session="/radio/session";
  const login=(key,opts={})=>call(session,"POST",{origin,"content-type":"application/json",...opts},JSON.stringify({key}));
  const key=grant("init");
  for(const path of ["/radio/","/radio/app.js","/radio/style.css"])assert.equal((await call(path)).status,200);
  assert.equal((await call(list,"GET",{cookie:"__Host-radio-p4=fixture"})).status,401);
  assert.equal((await call(list,"GET",{host:"other.example.com"})).status,403);
  assert.equal((await login(key,{origin:"https://other.example.com"})).status,403);
  assert.equal((await login("incorrect")).status,401);
  const auth=await login(key);
  assert.equal(auth.status,204);
  const value=auth.headers["set-cookie"][0];
  assert.ok(value.includes("Secure; HttpOnly; SameSite=Strict; Path=/radio/; Max-Age=1800"));
  const cookie=value.split(";")[0];
  const result=await call(list,"GET",{cookie});
  assert.equal(result.status,200);
  assert.equal((await call(list,"GET",{cookie:cookie+"; "+cookie})).status,401);
  const rows=JSON.parse(result.body).programs;
  assert.equal(rows.length,4);
  for(const row of rows){
    assert.deepEqual(Object.keys(row),["id","title","duration"]);
    const url="/radio/audio/"+row.id;
    assert.equal((await call(url,"GET",{range:"bytes=0-3"})).status,401);
    const full=await call(url,"GET",{cookie});
    const n=full.body.length;
    assert.equal(full.status,200);
    assert.equal(full.headers["content-type"],"audio/mpeg");
    assert.ok(full.headers["cache-control"].includes("no-store"));
    for(const [range,start,end] of [["0-9",0,9],["-9",n-9,n-1],["100-",100,n-1],["10-99999999",10,n-1]]){
      const r=await call(url,"GET",{cookie,range:"bytes="+range});
      assert.equal(r.status,206);
      assert.equal(r.headers["accept-ranges"],"bytes");
      assert.equal(r.headers["content-range"],"bytes "+start+"-"+end+"/"+n);
      assert.equal(Number(r.headers["content-length"]),end-start+1);
      assert.ok(r.body.equals(full.body.subarray(start,end+1)));
    }
    const head=await call(url,"HEAD",{cookie,range:"bytes=0-3"});
    assert.equal(head.status,206);assert.equal(head.body.length,0);
    for(const r of ["bytes="+n+"-","bytes=-0","bytes=7-3","bytes=0-1,3-4","bad"]){
      const resp=await call(url,"GET",{cookie,range:r});
      assert.equal(resp.status,416);assert.equal(resp.headers["content-range"],"bytes */"+n);
    }
  }
  for(const path of ["/","/reader/","/settings","/auth/login","/radio","/radio/admin","/radio/settings/bridge/v1/events","/radio/sender/","/radio/settings/bridge/v1/pair","/radio/settings/rss","/radio/generate","/radio/vault","/radio/../settings","/radio/%2e%2e/","/radio/audio/guide-4","/radio/access.sha256","/radio/programs?token=test","/radio/server.mjs"]){
    for(const method of ["GET","POST"])assert.equal((await call(path,method,{cookie,origin})).status,404,path);
  }
  assert.equal((await call(session,"DELETE",{cookie})).status,403);
  assert.equal((await call(session,"DELETE",{cookie,origin})).status,204);
  assert.equal((await call(list,"GET",{cookie})).status,401);
  const another=async()=>({cookie:(await login(key)).headers["set-cookie"][0].split(";")[0]});
  const old=await another();
  now+=1800000;
  assert.equal((await call(list,"GET",old)).status,401);
  const active=await another();
  grant("revoke");
  assert.equal((await call("/radio/audio/guide-0","GET",active)).status,401);
  assert.equal((await login(key)).status,401);
  const fresh=grant("init");
  assert.equal((await login(key)).status,401);
  assert.equal((await login(fresh)).status,204);
});
