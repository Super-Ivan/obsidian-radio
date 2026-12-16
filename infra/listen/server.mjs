import {createServer} from "node:http";
import {createHash,randomBytes,timingSafeEqual} from "node:crypto";
import {readFileSync,lstatSync} from "node:fs";
import {pathToFileURL} from "node:url";
import {catalog} from "./catalog.mjs";

const prefix="/radio/", cookie="__Secure-radio-listen";
const digest=s=>createHash("sha256").update(s).digest("hex");
const assets=new Map([["","index.html","text/html"],["app.js","app.js","text/javascript"],["style.css","style.css","text/css"]]
  .map(([route,file,type])=>[prefix+route,[readFileSync(new URL(file,import.meta.url)),type+"; charset=utf-8"]]));
const programs=catalog.map(([id,title,duration])=>({id,title,duration}));

function byteRange(header,n){
  if(header===undefined)return [0,n-1];
  const m=/^bytes=(\d*)-(\d*)$/i.exec(header.trim());
  if(!m||(!m[1]&&!m[2]))return null;
  const [,a,b]=m;
  const start=a?Number(a):Math.max(0,n-Number(b));
  const end=a&&b?Math.min(n-1,Number(b)):n-1;
  return start<=end&&start<n?[start,end]:null;
}
function sessionToken(header=""){
  const values=header.split(";").map(x=>x.trim()).filter(x=>x.startsWith(cookie+"="));
  if(values.length!==1)return "";
  const token=values[0].slice(cookie.length+1);
  return /^[\w-]{43}$/.test(token)?digest(token):"";
}
function grant(file){
  try{
    const st=lstatSync(file);
    if(!st.isFile()||st.size!==64)return "";
    const key=readFileSync(file,"utf8");
    return /^[a-f0-9]{64}$/.test(key)?key:"";
  }catch{return ""}
}
export function player({origin,file,media=new URL("./audio/",import.meta.url),now=Date.now}){
  const url=new URL(origin);
  if(url.protocol!=="https:"||origin!==url.origin||!file)throw Error("Expected exact HTTPS origin and grant file");
  const tracks=new Map(catalog.map(([id,,,sha])=>{
    const data=readFileSync(new URL(id+".mp3",media));
    if(digest(data)!==sha)throw Error("Unexpected audio: "+id);
    return [prefix+"audio/"+id,data];
  }));
  const sessions=new Map();
  let current="",attempts=0,resetAt=0;
  function refresh(){
    const hash=grant(file);
    if(hash!==current){sessions.clear();current=hash;attempts=0}
    for(const [key,expiry] of sessions)if(expiry<=now())sessions.delete(key);
    return hash;
  }
  return async function handle(req,res){
    const {url:path,method,headers:h}=req;
    const send=(status,data,type="application/json; charset=utf-8")=>{
      if(data!==undefined)res.setHeader("Content-Type",type);
      res.writeHead(status);
      res.end(data);
    };
    const setCookie=(value,seconds)=>res.setHeader("Set-Cookie",cookie+"="+value+
      "; Secure; HttpOnly; SameSite=Strict; Path=/radio/; Max-Age="+seconds);
    res.setHeader("Cache-Control","private, no-store");
    res.setHeader("Referrer-Policy","no-referrer");
    res.setHeader("X-Content-Type-Options","nosniff");
    res.setHeader("Cross-Origin-Resource-Policy","same-origin");
    res.setHeader("Content-Security-Policy","default-src 'none'; script-src 'self'; style-src 'self'; media-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    try{
      if(h.host!==url.host||(h.origin!==undefined&&h.origin!==origin))return send(403);
      if(method==="GET"&&assets.has(path))return send(200,...assets.get(path));
      const login=path===prefix+"session"&&(method==="POST"||method==="DELETE");
      const audio=(method==="GET"||method==="HEAD")&&tracks.has(path);
      if(!login&&!audio&&!(method==="GET"&&path===prefix+"programs"))return send(404);
      if(h["sec-fetch-site"]&&h["sec-fetch-site"]!=="same-origin")return send(403);
      const sid=sessionToken(h.cookie);
      refresh();
      if(login){
        if(h.origin!==origin)return send(403);
        if(method==="DELETE"){sessions.delete(sid);setCookie("",0);return send(204)}
        if(!/^application\/json(?:;\s*charset=utf-8)?$/i.test(h["content-type"]||""))return send(415);
        const n=Number(h["content-length"]);
        if(!Number.isInteger(n)||n<=0||n>256)return send(413);
        const chunks=[];
        for await(const chunk of req)chunks.push(chunk);
        let key;
        try{key=JSON.parse(Buffer.concat(chunks).toString()).key}catch{return send(400)}
        const hash=refresh();
        if(resetAt<=now()){resetAt=now()+60000;attempts=0}
        if(attempts>=20)return send(429);
        if(!hash||typeof key!=="string"||!/^[\w-]{43}$/.test(key)||
           !timingSafeEqual(Buffer.from(hash),Buffer.from(digest(key)))){
          attempts++;return send(401);
        }
        sessions.delete(sid);
        if(sessions.size>=16)sessions.delete(sessions.keys().next().value);
        const token=randomBytes(32).toString("base64url");
        sessions.set(digest(token),now()+1800000);
        setCookie(token,1800);
        return send(204);
      }
      if(!sessions.has(sid))return send(401);
      if(!audio)return send(200,JSON.stringify({programs,expiresAt:sessions.get(sid)}));
      const bytes=tracks.get(path), range=byteRange(h.range,bytes.length);
      res.setHeader("Accept-Ranges","bytes");
      if(!range){res.setHeader("Content-Range","bytes */"+bytes.length);return send(416)}
      const [a,b]=range;
      if(h.range)res.setHeader("Content-Range","bytes "+a+"-"+b+"/"+bytes.length);
      res.setHeader("Content-Length",b-a+1);
      return send(h.range?206:200,bytes.subarray(a,b+1),"audio/mpeg");
    }catch{if(res.headersSent)res.destroy();else send(400)}
  };
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  const [origin,port,file]=process.argv.slice(2);
  if(!/^\d{1,5}$/.test(port)||Number(port)<1024||Number(port)>65535)throw Error("Expected unprivileged port");
  createServer({requestTimeout:10000,headersTimeout:8000},player({origin,file}))
    .listen(Number(port),"127.0.0.1",()=>console.log("Loopback player ready on "+port+prefix));
}
