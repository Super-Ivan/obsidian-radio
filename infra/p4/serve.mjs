import {buildApp} from "./radio.mjs";
import {readFileSync,createReadStream,existsSync} from "node:fs";
import {createServer} from "node:https";
import {request} from "node:http";
import {access} from "./access.mjs";
import {randomBytes} from "node:crypto";
import {X509Certificate} from "node:crypto";
import {extname} from "node:path";
process.umask(0o077);
const root=process.env.P4_LOCAL_ROOT||"";
const read=name=>readFileSync(root+"/private/"+name,"utf8").trim();
const password=read("password"),secret=read("session");
if(password.length<24||secret.length<48)throw Error("Missing offline credentials");
globalThis.fetch=async()=>{throw Error("Outbound requests disabled")};
const internalPassword=randomBytes(32).toString("hex");
const app=await buildApp({offlineFeeds:true,auth:{password:internalPassword,secret,cookieName:"__Host-radio-p4"},logger:false,
  dbPath:root+"/data/radio.sqlite",storageRoot:root+"/data/storage",vaultRoot:"/data/no-vault"});
await app.ready();
const fingerprint=new X509Certificate(read("cert.pem")).fingerprint256;
const allowed=new Set(["GET /health","GET /auth/session","POST /auth/login","GET /programs","GET /programs/today",
  "GET /settings","GET /settings/bridge","POST /settings/bridge","POST /settings/bridge/v1/pair",
  "POST /settings/bridge/v1/events","GET /settings/rss","POST /settings/rss"]);
const types={".html":"text/html; charset=utf-8",".css":"text/css",".js":"text/javascript",".webp":"image/webp",".woff2":"font/woff2"};
const bootstrap=await app.inject({method:"POST",url:"/auth/login",payload:{password:internalPassword}});
if(bootstrap.statusCode!==204)throw Error("Cannot initialize local sessions");
const guard=access({file:root+"/data/storage/.p4-access",initial:password,
  origin:root?"https://127.0.0.1:18443":"https://192.168.0.42:18080",
  internal:bootstrap.headers["set-cookie"].split(";")[0]});
const tls=createServer({key:read("key.pem"),cert:read("cert.pem"),minVersion:"TLSv1.2"},(req,res)=>{
  const path=req.url.split("?")[0];
  res.setHeader("Cache-Control","no-store");
  res.setHeader("Content-Security-Policy","default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'");
  res.setHeader("X-Content-Type-Options","nosniff");
  res.setHeader("Referrer-Policy","no-referrer");
  if(req.method==="GET" && (path==="/"||path==="/index.html"||/^\/assets\/[\w.-]+\.(js|css|woff2|webp)$/.test(path))){
    const url=new URL("./web"+(path==="/"?"/index.html":path),import.meta.url);
    if(!existsSync(url)){res.writeHead(404);res.end();return}
    res.setHeader("content-type",types[extname(url.pathname)]);
    createReadStream(url).pipe(res);return;
  }
  const sid=guard.identify(req);
  if(path.startsWith("/auth/")&&path!=="/auth/session"){
    void guard.handle(req,res,path,sid).catch(()=>{
      if(res.headersSent)res.destroy();
      else {res.writeHead(503);res.end()}
    });
    return;
  }
  const media=/^\/media\/audio\/guide-[0-3]\.mp3$/.test(path) || /^\/programs\/[a-f0-9-]{36}\/transcript$/.test(path);
  if(path.startsWith("/sender/")||path==="/settings/certificate"){
    void sender(req,res,path).catch(()=>{if(!res.headersSent)res.writeHead(503);res.end()});
    return;
  }
  if(!allowed.has(req.method+" "+path) && !(req.method==="GET" && media)){
    res.writeHead(403,{"content-type":"application/json; charset=utf-8"});
    res.end(JSON.stringify({message:"内网验收版已关闭内容生产及外部请求。"}));return;
  }
  if(req.method==="POST"&&req.headers.origin&&req.headers.origin!==(root?"https://127.0.0.1:18443":"https://192.168.0.42:18080")){
    res.writeHead(403);res.end();return;
  }
  app.server.emit("request",req,res);
});
async function sender(req,res,path){
  const auth=await app.inject({method:"GET",url:"/settings/bridge",headers:{cookie:req.headers.cookie||""}});
  if(auth.statusCode!==200){
    if(path==="/sender/"&&req.method==="GET"){res.writeHead(302,{Location:"/#settings"});res.end();return}
    res.writeHead(401);res.end();return;
  }
  if(req.method==="GET" && path==="/settings/certificate"){
    res.writeHead(200,{"content-type":"application/json"});
    res.end(JSON.stringify({fingerprint}));return;
  }
  if(req.method==="GET" && ["/sender/","/sender/ui.js"].includes(path)){
    const file=path.endsWith("/")?"index.html":"ui.js";
    res.setHeader("content-type",types[extname(file)]);
    res.end(readFileSync(new URL("./sender-"+file,import.meta.url)));return;
  }
  const origin=root?"https://127.0.0.1:18443":"https://192.168.0.42:18080";
  const size=Number(req.headers["content-length"]);
  if(path!=="/sender/api"||req.method!=="POST"||req.headers.origin!==origin||
     req.headers["content-type"]!=="application/json"||!(size>0&&size<=65536)){
    res.writeHead(403);res.end();return;
  }
  // Only the sender API is proxied. No Radio cookies or client-selected destinations.
  const upstream=request({host:"sender",port:18481,path:"/api",method:"POST",
    headers:{host:"127.0.0.1:18481",origin:"http://127.0.0.1:18481","content-type":"application/json","content-length":size}},response=>{
    res.writeHead(response.statusCode,{"content-type":"application/json; charset=utf-8"});
    response.on("error",()=>res.destroy());response.pipe(res);
  });
  upstream.setTimeout(90000,()=>upstream.destroy());
  upstream.on("error",()=>{if(!res.headersSent)res.writeHead(503);res.end()});
  req.pipe(upstream);
}
tls.listen(root?18443:8443,root?"127.0.0.1":"0.0.0.0");
process.on("SIGTERM",()=>tls.close(async()=>{await app.close();process.exit(0)}));
