import {createHash,randomBytes,scryptSync,timingSafeEqual} from "node:crypto";
import {readFileSync,writeFileSync,renameSync,lstatSync} from "node:fs";
import {isIPv4} from "node:net";

// 只从受信的启动参数计算 Origin，不从 Host、转发头或请求体推导。
export function siteOrigin(env){
  if(env.P4_LOCAL_ROOT) return "https://127.0.0.1:18443";
  const host=env.RADIO_BIND,port=env.RADIO_PORT??"18080";
  if(typeof host!=="string" || !isIPv4(host) || typeof port!=="string" ||
     !/^[1-9][0-9]{3,4}$/.test(port) || Number(port)<1024 || Number(port)>65535){
    throw Error("Invalid RADIO_BIND or RADIO_PORT");
  }
  const [a,b]=host.split(".").map(Number);
  if(!(host==="127.0.0.1" || a===10 || (a===172&&b>=16&&b<=31) || (a===192&&b===168))){
    throw Error("A private IPv4 radio address is required");
  }
  return "https://"+host+":"+port;
}
const name="__Host-radio-p4";
const hash=x=>createHash("sha256").update(x).digest("hex");
const random=()=>randomBytes(32).toString("base64url");
const derive=(password,salt)=>scryptSync(password,salt,32,{N:32768,r:8,p:3,maxmem:64*1024*1024}).toString("hex");
const eq=(a,b)=>timingSafeEqual(Buffer.from(a,"hex"),Buffer.from(b,"hex"));
const life=90*86400;
const cookie=(token,age)=>name+"="+token+"; Secure; HttpOnly; SameSite=Strict; Path=/"+(age===null?"":"; Max-Age="+age);
export function access({file,origin,initial,internal,now=Date.now}){
  const st=lstatSync(file);
  if(!st.isFile()||(process.platform!=="win32"&&(st.mode&0o077)))throw Error("Access state permissions");
  let db=JSON.parse(readFileSync(file,"utf8"));
  if(db.v!==1||!Array.isArray(db.sessions)||!(db.credential===null||
     (/^[a-f0-9]{64}$/.test(db.credential?.digest)&&/^[\w-]{43}$/.test(db.credential?.salt))))throw Error("Invalid access state");
  function save(next){
    const tmp=file+"."+random();
    writeFileSync(tmp,JSON.stringify(next),{flag:"wx",mode:0o600,flush:true});
    renameSync(tmp,file);
    db=next;
  }
  const valid=password=>typeof password==="string"&&password.length<=512&&
    (db.credential?eq(derive(password,db.credential.salt),db.credential.digest):eq(hash(password),hash(initial)));
  let failures=0,until=0;
  const active=id=>db.sessions.some(s=>s.id===id&&s.until>now());
  function identify(req){
    const values=(req.headers.cookie||"").split(";").map(x=>x.trim()).filter(x=>x.startsWith(name+"="));
    const token=values.length===1?values[0].slice(name.length+1):"";
    const id=/^[\w-]{43}$/.test(token)?hash(token):"";
    // Only an active external token may receive the in-process Fastify credential.
    req.headers.cookie=active(id)?internal:"";
    return id;
  }
  async function handle(req,res,path,id){
    function answer(status,message){
      res.writeHead(status,{"Content-Type":"application/json; charset=utf-8"});
      res.end(message?JSON.stringify({message}):undefined);
    }
    const login=path==="/auth/login";
    if(req.method!=="POST"||![ "/auth/login","/auth/logout","/auth/revoke-all","/auth/password"].includes(path))
      return answer(403);
    const h=req.headers;
    if((!login||h.origin!==undefined)&&h.origin!==origin)return answer(403);
    if(h["sec-fetch-site"]&&!["same-origin","none"].includes(h["sec-fetch-site"]))return answer(403);
    if(!/^application\/json(?:;\s*charset=utf-8)?$/i.test(h["content-type"]||""))return answer(415);
    if(Number(h["content-length"])>8192)return answer(413);
    const pieces=[];let bytes=0;
    for await(const part of req){bytes+=part.length;if(bytes>8192)return answer(413);pieces.push(part)}
    let body;
    try{body=JSON.parse(Buffer.concat(pieces).toString("utf8"))}catch{return answer(400)}
    if(!body||typeof body!=="object"||Array.isArray(body))return answer(400);
    if(!login&&!active(id))return answer(401,"登录已失效，请重新登录。");
    if(login||path==="/auth/password"){
      if(now()>=until){until=now()+60000;failures=0}
      if(failures>=20)return answer(429,"尝试次数过多，请稍后再试。");
      if(!valid(body.password)){
        failures++;
        return answer(login?401:400,login?"登录口令不正确。":"当前口令不正确。");
      }
    }
    if(login){
      const remember=body.remember===true;
      const token=random();
      const sessions=db.sessions.filter(s=>s.until>now()&&s.id!==id);
      sessions.push({id:hash(token),until:now()+(remember?life:14400)*1000});
      save({...db,sessions:sessions.slice(-128)});
      res.setHeader("Set-Cookie",cookie(token,remember?life:null));
      return answer(204);
    }
    if(path==="/auth/password"){
      const next=body.next;
      if(typeof next!=="string"||[...next].length<6||[...next].length>128||
         next.trim()!==next||/[\p{Cc}\p{Cs}]/u.test(next)||next===body.password)
        return answer(400,"新口令需与原口令不同，长度为 6 至 128 个字符，首尾不能有空格。");
      const salt=random();
      save({v:1,credential:{salt,digest:derive(next,salt)},sessions:[]});
    }else save({...db,sessions:path==="/auth/logout"?db.sessions.filter(s=>s.id!==id):[]});
    res.setHeader("Set-Cookie",cookie("",0));
    answer(204);
  }
  return {identify,handle};
}
