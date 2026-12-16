import { createHash } from "node:crypto";
import { lookup } from "node:dns/promises";
import { get } from "node:https";
import ipaddr from "ipaddr.js";
import { SaxesParser } from "saxes";
import { decodeHTML } from "entities";
import type { FastifyInstance } from "fastify";
import type { AppContext } from "./app";

export type Story = {bridge?:string;id:string; itemId:string; digest:string; title:string; text:string; link:string; date:string; author:string; summary:boolean};
type Feed = {total?:number;url:string; title:string; updated:string; stories:Story[]; failed?:boolean};
const hash = (value:string) => createHash("sha256").update(value).digest("hex");
export function feedUrl(raw:string) {
  const u = new URL(raw);
  if (u.protocol!=="https:" || u.username || u.password || u.port || !u.hostname.includes(".") ||
      u.hostname.includes(":") || ipaddr.isValid(u.hostname) || raw.length>2048) throw Error("地址无效");
  u.hash="";
  return u;
}
export const isPublic = (ip:string) => ipaddr.IPv4.isValid(ip) && ipaddr.IPv4.parse(ip).range()==="unicast";
export async function download(u:URL) {
  // Resolve once and pin the exact public address for this TLS connection.
  const answers = await lookup(u.hostname,{family:4,all:true});
  if (!answers.length || answers.some(a=>!isPublic(a.address))) throw Error("非公开地址");
  return new Promise<string>((resolve,reject)=>{
    get(u,{agent:false, family:4, signal:AbortSignal.timeout(10000),
      lookup:(_host,_options,cb)=>cb(null,answers[0].address,4),
      headers:{"User-Agent":"RadioReader/1.0",Accept:"application/rss+xml, application/atom+xml, application/xml, text/xml"}
    },res=>{
      res.on("error",reject);
      if (res.statusCode!==200) { res.destroy(); reject(Error("需要直接订阅地址")); return; }
      const chunks:Buffer[]=[];
      let size=0;
      res.on("data",(chunk:Buffer)=>{
        size+=chunk.length;
        if (size>2_000_000) { res.destroy(); reject(Error("订阅过大")); }
        else chunks.push(chunk);
      });
      res.on("end",()=>resolve(Buffer.concat(chunks).toString("utf8")));
    }).on("error",reject);
  });
}
function plain(raw:string) {
  return decodeHTML(raw.slice(0,100000).replace(/<[^<>]{0,2048}>/g," ")).replace(/\s+/g," ").trim();
}
export function parseFeed(xml:string,url:string):Feed {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw Error("不支持 DTD");
  const parser = new SaxesParser();
  // Resolve repeated GUIDs before applying the window. Never let a duplicate
  // remove a preview-only restriction within this response.
  const byItem=new Map<string,Story>();
  const time=(s:Story)=>Date.parse(s.date)||0;

  function collect(story:Story) {
    const old=byItem.get(story.itemId);
    if (!old) { byItem.set(story.itemId,story); return; }
    const order=bridgeVersion(story)&&bridgeVersion(old) ? bridgeVersion(story)-bridgeVersion(old) : time(story)-time(old);
    const selected=order>0 ? story : old;
    selected.bridge ||= old.bridge || story.bridge;
    byItem.set(story.itemId,selected);
  }
  let category="",bridgeMarker="",channelCategory="",manualSource="";
  let title="", root="", depth=0, itemDepth=0, field="";
  let item:Record<string,string>=Object.create(null);
  parser.on("opentag",tag=>{
    const name=tag.name.toLowerCase();
    if (++depth>48) throw Error("嵌套过深");
    if (depth===1) root=name;
    if (!itemDepth && root==="rss" && depth===3 && name==="category"){
      field="channelCategory";
      channelCategory="";
    } else if (!itemDepth && (name==="item" || name==="entry")) {
      bridgeMarker="";
      itemDepth=depth;
      item=Object.create(null);
    } else if (itemDepth && depth===itemDepth+1) {
      field=name;
      if (name==="category") category=String(tag.attributes.term??"");
      if (name==="link" && tag.attributes.href && (!tag.attributes.rel || tag.attributes.rel==="alternate"))
        item.link=String(tag.attributes.href);
    } else if (!itemDepth && !title && name==="title") field="feedTitle";
  });
  const append=(s:string)=>{
    if (itemDepth && field==="category") category+=s;
    else if (itemDepth && field) item[field]=(item[field]||"")+s;
    else if (field==="channelCategory") channelCategory+=s;
    else if (field==="feedTitle") title+=s;
  };
  parser.on("text",append);
  parser.on("cdata",append);
  parser.on("closetag",()=>{
    if (!itemDepth && depth===3 && field==="channelCategory"){
      const marker=/^feedbridge-manual-v1:([A-Za-z0-9_-]{1,128})$/.exec(channelCategory.trim());
      if(marker)manualSource=marker[1];
    }
    if (itemDepth && depth===itemDepth+1 && field==="category" && category.trim().startsWith("feedbridge-v1:"))
      bridgeMarker=category.trim();
    if (itemDepth && depth===itemDepth) {
      const full=item["content:encoded"] || item.content;
      const bridge=bridgeMarker || undefined;
      const raw=full || item.description || item.summary || "";
      // FeedBridge HTML-escapes text before wrapping it in CDATA. The 2 MB
      // transport limit still applies, but escaped length is not body length.
      const text=bridge ? decodeHTML(raw.replace(/<br\s*\/?>/gi,"\n").replace(/<[^<>]{0,2048}>/g,"")).trim()
        : plain(raw).slice(0,24000);
      // snapshot.py writes literal XML text. Saxes has already decoded it once.
      const literal=manualSource && bridge?.startsWith("feedbridge-v1:"+manualSource+":");
      const headline=(literal ? (item.title||"").trim() : plain(item.title||"")).slice(0,200);
      let link="";
      try { if (item.link) link=feedUrl(item.link.trim()).href; } catch { /* no external navigation */ }
      const itemId=hash(url+"\n"+(item.guid||item.id||link||headline));
      const digest=hash(text);
      const id=hash(url+"\n"+(item.guid||item.id||link||headline)+"\n"+text);
      if (text && headline)
        collect({id,itemId,digest,bridge,title:headline,text,link,date:(item.updated||item.pubdate||item.published||"").slice(0,64),
          author:plain(item["dc:creator"]||item.author||"").slice(0,100),summary:!full});
    }
    if (itemDepth===depth) itemDepth=0;
    if (!itemDepth || depth===itemDepth+1) field="";
    depth--;
  });
  parser.write(xml).close();
  if (!["rss","feed","rdf:rdf"].includes(root)) throw Error("不是 RSS 或 Atom");
  const stories=[...byItem.values()].sort((a,b)=>time(b)-time(a)).slice(0,25);
  return {url,total:byItem.size,title:plain(title).slice(0,150)||new URL(url).hostname,stories,updated:new Date().toISOString()};
}

function bridgeVersion(story:Story) {
  const n=Number(story.bridge?.split(":")[3]);
  return Number.isSafeInteger(n) && n>0 ? n : 0;
}

// Compare only the current subscription window. Never resurrect missing entries.
// A stale or stripped mirror must not promote a preview to a production source.
export function reconcileFeed(previous:Feed, incoming:Feed):Feed {
  const seen=new Map(previous.stories.map(s=>[s.itemId,s]));
  const stories=incoming.stories.map(next=>{
    const prior=seen.get(next.itemId);
    if (!prior?.bridge) return next;
    if (!next.bridge) return {...next,bridge:prior.bridge};
    if (bridgeVersion(prior)>bridgeVersion(next)) return prior;
    return next;
  });
  return {...incoming,stories};
}

export const feedsFor=(ctx:AppContext)=>ctx.repositories.preferences.get<Feed[]>(ctx.ownerId,"feeds",[]);
export function registerFeeds(app:FastifyInstance,ctx:AppContext,read=download,offline:boolean | "manual"=false) {
  if(offline) {
    // Keep drafts outside live feeds so a restart or profile switch cannot silently subscribe.
    const drafts=()=>ctx.repositories.preferences.get<Feed[]>(ctx.ownerId,"offlineFeeds",[]);
    const pending=new Set<string>();
    const canonical=(raw:unknown)=>{
      if(typeof raw!=="string")throw Error();
      const u=feedUrl(raw);
      if(u.search || raw.includes("#") || /\.(local|lan|localhost|internal)\.?$/i.test(u.hostname))throw Error();
      return u;
    };
    const preview=(xml:unknown,url:string)=>{
      if(typeof xml!=="string"||Buffer.byteLength(xml)>2_000_000)throw Error();
      const parsed=parseFeed(xml,url);
      if(!parsed.stories.length)throw Error();
      // The response is transient. Never save parsed stories into production feeds.
      return {...parsed,stories:parsed.stories.map(({link,...story})=>({...story,link:""}))};
    };
    app.get("/settings/rss",async req=>(req.query as {view?:string}).view==="drafts"
      ? {manual:offline==="manual",feeds:drafts()} : drafts());
    app.post("/settings/rss",{bodyLimit:4_100_000},async(req,reply)=>{
      const data=req.body as {action:string;url?:string;xml?:string};
      reply.header("Cache-Control","no-store");
      if(data?.action==="previewFile"){
        try{
          return preview(data.xml,"https://preview.invalid/local.xml");
        }catch{return reply.code(400).send({message:"无法预览。请选择含有效文章的 UTF-8 RSS 或 Atom 文件，最大 2 MB，不支持 DTD。"});}
      }
      if(data?.action==="refresh" && offline==="manual"){
        let u:URL;
        try{u=canonical(data.url);}catch{return reply.code(400).send({message:"请检查公开 HTTPS 订阅地址。"});}
        const url=u.href;
        const saved=()=>drafts().some(f=>f.url===url);
        if(!saved())return reply.code(404).send({message:"请先保存订阅地址。"});
        if(pending.has(url)||pending.size>=3)return reply.code(429).send({message:"正在刷新，请稍后重试。"});
        pending.add(url);
        try{
          const result=preview(await read(u),url);
          if(!saved())return reply.code(404).send({message:"订阅已移除。"});
          return result;
        }catch{return reply.code(400).send({message:"未能读取公开订阅，请检查来源是否可直接访问。"});}
        finally{pending.delete(url);}
      }
      if(!["add","remove"].includes(data?.action))return reply.code(403).send({message:"离线模式不抓取订阅。"});
      try {
        const feeds=drafts();
        if(data.action==="remove"){
          // Allow removal of drafts accepted before the current address restrictions.
          if(typeof data.url!=="string")throw Error();
          ctx.repositories.preferences.put(ctx.ownerId,"offlineFeeds",feeds.filter(f=>f.url!==data.url));
        }else{
          const u=canonical(data.url),url=u.href;
          if(feeds.length>=20||feeds.some(f=>f.url===url))throw Error();
          ctx.repositories.preferences.put(ctx.ownerId,"offlineFeeds",[{url,title:u.hostname,updated:"",stories:[]},...feeds]);
        }
        return drafts();
      }catch{return reply.code(400).send({message:"请填写不重复、无查询参数的公开 HTTPS 地址，最多 20 个。"});}
    });
    return;
  }
  const busy=new Set<string>();
  const save=(feeds:Feed[])=>ctx.repositories.preferences.put(ctx.ownerId,"feeds",feeds);
  async function refresh(url:string,adding:boolean) {
    if (busy.has(url) || busy.size>=3) throw Error();
    busy.add(url);
    try {
      const feed=parseFeed(await read(feedUrl(url)),url);
      if (closed) return;
      const current=feedsFor(ctx);
      if (adding && current.length<20 && !current.some(f=>f.url===url)) save([feed,...current]);
      else if (!adding) save(current.map(f=>f.url===url?reconcileFeed(f,feed):f));
      else throw Error();
    } catch {
      if (!closed && !adding) save(feedsFor(ctx).map(f=>f.url===url?{...f,failed:true}:f));
      throw Error("订阅更新失败");
    } finally {busy.delete(url);}
  }
  app.get("/settings/rss",async()=>feedsFor(ctx));
  app.post("/settings/rss",async(req,reply)=>{
    const data=req.body as {action:string;url:string};
    try {
      if (typeof data?.url!=="string") throw Error();
      const url=feedUrl(data.url).href;
      const feeds=feedsFor(ctx);
      const exists=feeds.some(f=>f.url===url);
      if (data.action==="remove") save(feeds.filter(f=>f.url!==url));
      else if (data.action==="add" && !exists && feeds.length<20) await refresh(url,true);
      else if (data.action==="refresh" && exists) await refresh(url,false);
      else throw Error();
      return feedsFor(ctx);
    } catch {return reply.code(400).send({message:"请检查是否为未重复、无需跳转的公开 HTTPS 订阅地址，上限 20 个。"});}
  });
  let running=false, closed=false;
  const timer=setInterval(async()=>{
    if (running) return;
    running=true;
    try {
      for (const {url} of feedsFor(ctx)) {
        if (closed) break;
        await refresh(url,false).catch(()=>{});
      }
    } finally { running=false; }
  },3600000);
  timer.unref();
  app.addHook("onClose",async()=>{ closed=true; clearInterval(timer); });
}
