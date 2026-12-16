import { Bridge } from "./bridge";
import { useState } from "react";
import { api, type Editor, type Feed, type SettingsResponse } from "../lib/api";

const names:Record<string,string>={deepseek:"DeepSeek",openai:"OpenAI","opencode-go":"OpenCode Go"};
const message=(e:unknown)=>e instanceof Error ? e.message : "操作失败，请重试。";
const toggle=(folders:string[],f:string)=>folders.includes(f)?folders.filter(item=>item!==f):[...folders,f];

export function Production({settings}:{settings:SettingsResponse & {editor:Editor}}) {
  const [saved,setSaved]=useState(settings.editor);
  const [draft,setDraft]=useState(saved);
  const [key,setKey]=useState("");
  const [clear,setClear]=useState(false);
  const [busy,setBusy]=useState(false);
  const [status,setStatus]=useState("");
  const changed=draft!==saved || !!key || clear;
  const voice=settings.ttsProvider==="deepseek"?"DeepSeek":"Edge TTS";
  const update=(patch:Partial<Editor>)=>{setDraft({...draft,...patch});setStatus("");};
  const submit=async(test:boolean)=>{
    setBusy(true);
    try {
      if(test){
        setStatus("正在发送测试短句…");
        const result=await api.testEditor();
        setStatus(result.ok?"模型可用。":"模型未通过测试，将回退原文朗读。请核对密钥和模型 ID。");
      } else {
        const result=await api.saveEditor({...draft,apiKey:key,clear});
        setSaved(result);setDraft(result);setKey("");setClear(false);
        setStatus(!result.enabled?"已保存，当前仅朗读原文。":result.configured?"已保存，可测试模型连接。":"已保存，未配置密钥，当前仅朗读原文。");
      }
    } catch(e){setStatus(message(e));}
    finally{setBusy(false);}
  };
  return <>
    <section className="scope-editor production">
      <h3>AI 节目编辑</h3>
      <p>保存后对新任务生效。只编辑授权内容，未开启、未配置、稿件过长或模型调用失败时朗读原文。</p>
      <fieldset disabled={busy}>
        <label><input type="checkbox" checked={draft.enabled} onChange={()=>update({enabled:!draft.enabled})}/>默认使用 AI 编辑</label>
        <div className="production-grid">
          <label>模型提供商<select value={draft.provider} onChange={e=>{
            const provider=e.target.value;
            update({provider,model:draft.models[provider][0],editFolders:[],editUploads:false,editRss:false});setKey("");setClear(false);
          }}>{Object.keys(draft.models).map(p=><option value={p} key={p}>{names[p]||p}</option>)}</select></label>
          <label>模型 ID<input type="text" list="radio-models" value={draft.model} onChange={e=>update({model:e.target.value})}/></label>
          <datalist id="radio-models">{draft.models[draft.provider].map(id=><option key={id} value={id}/>)}</datalist>
        </div>
        <label className="keybox">API Key<input type="password" autoComplete="new-password" value={key}
          onChange={e=>{setKey(e.target.value);setClear(false);}}
          placeholder={saved.configured && draft.provider===saved.provider?"已配置，留空保留":"留空使用服务器密钥"}/></label>
        {saved.stored && draft.provider===saved.provider && <label><input type="checkbox" checked={clear}
          onChange={()=>{setClear(!clear);setKey("");}}/>清除已保存的编辑密钥，恢复环境配置</label>}
        {saved.stored && draft.provider!==saved.provider && <small>保存新提供商将清除之前填写的编辑密钥。</small>}
        <h4>云端使用授权</h4>
        <p>定时任务只处理勾选语音的目录，授权包含子目录。手动合成按次确认。取消 AI 授权仍可原文朗读。</p>
        {settings.eligibleFolders.map(f=><div key={f} className="permit"><strong>{f}</strong>
          <label><input type="checkbox" checked={draft.voiceFolders.includes(f)}
            onChange={()=>update({voiceFolders:toggle(draft.voiceFolders,f)})}/>{voice} 定时合成</label>
          <label><input type="checkbox" checked={draft.editFolders.includes(f)}
            onChange={()=>update({editFolders:toggle(draft.editFolders,f)})}/>{names[draft.provider]} 编辑</label>
        </div>)}
        <label><input type="checkbox" checked={draft.editUploads} onChange={()=>update({editUploads:!draft.editUploads})}/>允许将手动上传的笔记交给 {names[draft.provider]} 编辑</label>
        <label><input type="checkbox" checked={draft.editRss} onChange={()=>update({editRss:!draft.editRss})}/>允许将选中的 RSS 文章交给 {names[draft.provider]} 编辑</label>
        <div className="permit">
          <button type="button" className="action-pill" disabled={!draft.model} onClick={()=>void submit(false)}>保存编辑与授权</button>
          <button type="button" className="library-link" disabled={changed||!saved.configured} onClick={()=>void submit(true)}>测试已保存的模型</button>
        </div>
        <small>测试只发送 OK，不含笔记，可能产生少量费用。</small>
      </fieldset>
      <span role="status">{status}</span>
    </section>
    <Bridge editor={saved} provider={settings.ttsProvider??"edge"}/>
    <Inbox settings={settings} editor={saved} voice={voice}/>
  </>;
}

function Inbox({settings,editor,voice}:{settings:SettingsResponse;editor:Editor;voice:string}) {
  const [feeds,setFeeds]=useState<Feed[]>([]);
  const [url,setUrl]=useState("");
  const [status,setStatus]=useState("");
  const [busy,setBusy]=useState(false);
  const run=async(action:string,value="")=>{
    if(busy)return;
    setBusy(true); setStatus("处理中…");
    try {
      if(action==="produce"){
        await api.queueGeneration({mode:"interactive",storyId:value,consent:settings.ttsProvider??"edge"});
        setStatus("已加入队列，请到节目库收听。");
      }else{
        const result=action==="list"?await api.feeds():await api.changeFeed(action,value);
        setFeeds(result);setStatus(result.length?"已同步 "+result.length+" 个订阅。":"还没有订阅。");
        if(action==="add")setUrl("");
      }
    }catch(e){setStatus(message(e));}finally{setBusy(false);}
  };
  return <section className="scope-editor production">
    <h3>RSS 收件箱</h3>
    <p>公开 HTTPS 订阅，每小时刷新，按文章标识合并后显示最近 25 篇。只读取订阅正文或摘要，不抓取原网页。FeedBridge 仅供预览，制作请到设备收件箱确认。</p>
    <fieldset disabled={busy}>
      <label className="keybox">订阅地址<input type="url" value={url} placeholder="https://…/feed.xml" onChange={e=>setUrl(e.target.value)}/></label>
      <div className="permit"><button className="action-pill" disabled={!url.trim()} onClick={()=>void run("add",url.trim())}>添加订阅</button>
      <button className="library-link" onClick={()=>void run("list")}>查看全部订阅</button></div>
      <span role="status">{status}</span>
      {feeds.map(feed=><details key={feed.url}>
        <summary>{feed.title} · {feed.stories.length} 篇</summary>
        <small>{feed.url} · {feed.failed?"刷新失败，保留上次内容":new Date(feed.updated).toLocaleString()}</small>
        <div className="permit"><button className="library-link" onClick={()=>void run("refresh",feed.url)}>刷新</button>
        <button className="library-link" onClick={()=>void run("remove",feed.url)}>取消订阅</button></div>
        {feed.stories.map(s=><details key={s.id}><summary>{s.summary?"摘要":"正文"} · {s.title}</summary>
          <small>{s.author} {s.date} {s.link && <a href={s.link} target="_blank" rel="noopener noreferrer">查看来源 ↗</a>}</small>
          <p className="story-body">{s.text}</p>
          {s.bridge ? <small>仅供预览，请从配对设备收件箱确认制作。</small> : <button className="action-pill" onClick={()=>void run("produce",s.id)}>
            {editor.enabled&&editor.editRss&&editor.configured?names[editor.provider]+" 编辑 · ":""}同意交给 {voice} 合成此篇</button>}
        </details>)}
      </details>)}
    </fieldset>
  </section>;
}
