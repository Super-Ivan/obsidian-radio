import { useEffect, useRef, useState } from "react";
import { api, type Feed } from "../lib/api";

const limit=2_000_000;
function dateLabel(value:string){
  const date=new Date(value);
  return Number.isNaN(date.valueOf())?"":date.toLocaleDateString("zh-CN");
}

export function PreviewFeeds(){
  const [url,setUrl]=useState("");
  const [drafts,setDrafts]=useState<Feed[]>([]);
  const [manual,setManual]=useState(false);
  const [file,setFile]=useState<File>();
  const [preview,setPreview]=useState<{feed:Feed;source:string}>();
  const [message,setMessage]=useState("");
  const [busy,setBusy]=useState(false);
  const [ready,setReady]=useState(false);
  const chooser=useRef<HTMLInputElement>(null);
  useEffect(()=>{
    let active=true;
    api.feedDrafts().then(data=>{
      if(active){setDrafts(data.feeds);setManual(data.manual);setReady(true);}
    }).catch(()=>{if(active)setMessage("订阅配置读取失败，请重新打开设置。");});
    return ()=>{active=false;};
  },[]);
  async function run(action:"add"|"remove"|"refresh"|"previewFile",value=""){
    setBusy(true);
    setMessage("正在处理…");
    try{
      if(action==="add"||action==="remove"){
        setDrafts(await api.changeFeed(action,value));
        if(action==="add")setUrl("");
        if(action==="remove"&&preview?.feed.url===value)setPreview(undefined);
        setMessage(action==="add"?"地址已保存，未自动抓取。":"已移除地址。");
        return;
      }
      let feed:Feed;
      if(action==="previewFile"){
        if(!file||!file.size||file.size>limit)throw Error("请选择非空文件，最大 2 MB。");
        let xml:string;
        try{xml=new TextDecoder("utf-8",{fatal:true}).decode(await file.arrayBuffer());}
        catch{throw Error("文件读取失败，请使用 UTF-8 编码。");}
        feed=await api.previewFeed({action,xml});
      }else feed=await api.previewFeed({action,url:value});
      setPreview({feed,source:action==="refresh"?value:"本地文件 · "+file?.name});
      const total=feed.total??feed.stories.length;
      const hidden=total-feed.stories.length;
      setMessage(hidden>0
        ? "共 "+total+" 篇，显示最近 "+feed.stories.length+" 篇，另有 "+hidden+" 篇未展示。可分批导出后预览。"
        : "预览已更新，共 "+total+" 篇。");
    }catch(e){
      setMessage((e instanceof Error?e.message:"操作失败")+(preview?" 当前仍显示上次预览。":""));
    }finally{setBusy(false);}
  }
  return <details>
    <summary>RSS 与 Atom 选材 · {drafts.length} / 20 · {manual?"手动刷新":"离线预览"}</summary>
    <p>仅供电台选材，最多显示最近 25 篇。文章仅在本页预览，不保存到节目库，不触发编辑或制播。</p>
    <fieldset disabled={busy}>
      <h4>从文件预览</h4>
      <p>选择公开的 RSS 或 Atom 文件。点「预览文件」才会把文件内容发给当前电台解析。不访问文中的链接。请勿上传私密笔记。</p>
      <label className="keybox">订阅文件 · UTF-8，最大 2 MB
        <input ref={chooser} type="file" accept=".rss,.atom,.xml,application/rss+xml,application/atom+xml,application/xml,text/xml"
          onChange={e=>{setFile(e.target.files?.[0]);setMessage("");}}/>
      </label>
      <button className="library-link" disabled={!file} onClick={()=>void run("previewFile")}>预览文件</button>
      <h4>公开订阅地址</h4>
      <p>{manual?"选择「刷新预览」时，电台才会访问该来源。":"当前电台没有外网连接，保存地址不会发起请求。可用上方文件预览。"}</p>
      <label className="keybox">公开 HTTPS 地址<input type="url" value={url} placeholder="https://example.org/feed.xml" onChange={e=>setUrl(e.target.value)}/></label>
      <button className="library-link" disabled={!ready||!url.trim()||drafts.length>=20} onClick={()=>void run("add",url.trim())}>保存地址</button>
      {drafts.map(f=><div key={f.url}><p>{f.url}</p>
        {manual&&<button className="library-link" onClick={()=>void run("refresh",f.url)}>刷新预览</button>}
        <button className="library-link" onClick={()=>void run("remove",f.url)}>移除</button>
      </div>)}
    </fieldset>
    <p role="status">{message}</p>
    {preview&&<section>
      <h4>{preview.feed.title}</h4><p>{preview.source}</p>
      <button className="library-link" disabled={busy} onClick={()=>{
        setPreview(undefined);setMessage("");setFile(undefined);
        if(chooser.current)chooser.current.value="";
      }}>清除预览</button>
      {preview.feed.stories.map(s=><details key={s.id}>
        <summary>{s.title}</summary>
        <small>{[s.bridge?"FeedBridge · 仅预览":"",s.summary?"摘要":"正文",s.author,dateLabel(s.date)].filter(Boolean).join(" · ")}</small>
        <p style={{whiteSpace:"pre-wrap",overflowWrap:"anywhere"}}>{s.text}</p>
      </details>)}
    </section>}
  </details>;
}
