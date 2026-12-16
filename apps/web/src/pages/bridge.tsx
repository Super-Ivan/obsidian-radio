import { useEffect, useState } from "react";
import { OfflineSettings } from "./offline-settings";
import { api, type Editor } from "../lib/api";

export function Bridge({ editor, provider, previewOnly=false }: { editor?: Editor; provider: string; previewOnly?:boolean }) {
  const [data, setData] = useState<Awaited<ReturnType<typeof api.bridge>>>();
  const [status, setStatus] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState("");
  const model = editor?.enabled && editor.configured ? editor.provider + "/" + editor.model : undefined;
  const [bundle,setBundle]=useState("");
  const [hint,setHint]=useState("");
  useEffect(()=>{
    if(!bundle)return;
    const timer=setTimeout(()=>{setBundle("");setHint("配对信息已过期，请重新生成。")},600000);
    return ()=>clearTimeout(timer);
  },[bundle]);
  async function quickPair(){
    setBusy(true);setHint("");setStatus("");setCode("");setBundle("");
    try{
      const pin=(await api.certificate()).fingerprint.replace(/:/g,"").toLowerCase();
      if(!/^[0-9a-f]{64}$/.test(pin)||!/^https:\/\/[0-9.]+(?::[0-9]+)?$/.test(location.origin))
        throw Error("请从电台内网 HTTPS 地址打开并核对证书。");
      const {pair}=await api.changeBridge({action:"invite",name:name.trim()||"FeedBridge · NAS"});
      if(!pair)throw Error("电台没有返回配对码。");
      const value=["FB1",location.origin,pin,pair].join("|");
      setBundle(value);
      try{
        await navigator.clipboard.writeText(value);
        setHint("已复制，10 分钟有效。请只粘贴到自己的 FeedBridge。");
      }catch{setHint("浏览器未允许复制，请选中下方完整信息手动复制。")}
      setData(await api.bridge());
    }catch(e){setStatus(e instanceof Error?e.message:"配对信息生成失败，请刷新页面。")}
    finally{setBusy(false)}
  }
  async function run(action: string, options: Record<string, unknown> = {}) {
    setBusy(true);
    setStatus("");
    try {
      if (action === "produce") {
        await api.queueGeneration({
          mode: "interactive",
          consent: provider,
          deliveryId: String(options.event),
        });
        setStatus("已加入制作队列。");
      } else if (action !== "list") {
        const res = await api.changeBridge({ action, ...options });
        setCode(res.pair ?? "");
        setBundle("");setHint("");
        setStatus(res.pair ? "配对码仅显示一次，10 分钟内有效。" : "已更新。");
      }
      setData(await api.bridge());
    } catch (e) {
      setStatus(e instanceof Error ? e.message : "操作失败");
    } finally {
      setBusy(false);
    }
  }
  useEffect(()=>{if(previewOnly) void run("list");},[previewOnly]);
  if(previewOnly) return <section className="scope-editor production">
    <OfflineSettings pairing={<div style={{minWidth:0}}>
      <label className="keybox">设备名称（选填）<input value={name} maxLength={64} placeholder="FeedBridge · NAS" onChange={e=>setName(e.target.value)}/></label>
      <button className="action-pill" disabled={busy} onClick={()=>void quickPair()}>复制配对信息</button>
      <p role="status">{hint}</p>
      {bundle&&<div>
        <input aria-label="完整配对信息" readOnly style={{width:"100%"}} onFocus={e=>e.target.select()} value={bundle}/>
        <button className="library-link" onClick={async()=>{
          try{await navigator.clipboard.writeText(bundle);setHint("已再次复制原信息，有效期不延长。")}
          catch{setHint("请点击上方文本框全选并手动复制。")}
        }}>再次复制</button>
        <button className="library-link" onClick={()=>{setBundle("");setHint("")}}>隐藏配对信息</button>
      </div>}
    </div>}/>
    <details style={{overflowWrap:"anywhere"}}>
      <summary>旧版手动配对与设备撤销 · {data?.devices.length??0} 台</summary>
      <label className="keybox">设备名称<input value={name} maxLength={64} placeholder="例如，书房 NAS" onChange={e=>setName(e.target.value)}/></label>
      <button className="library-link" disabled={busy||!name.trim()} onClick={()=>void run("invite",{name:name.trim()})}>获取配对码</button>
      {code&&<p>仅显示一次，10 分钟有效。<code style={{userSelect:"all"}}>{code}</code></p>}
      <p>撤销后不能继续投递或撤回。请先在原工具撤回需要移除的笔记。</p>
      {data?.devices.map(d=><p key={d.source}>{d.name} · {d.paired?"已连接":"等待配对"} <button className="library-link" disabled={busy} onClick={()=>{if(confirm("确定撤销设备「"+d.name+"」？"))void run("revoke",{source:d.source})}}>撤销设备</button></p>)}
    </details>
    <p>重新配对前，先用原设备撤回需要移除的笔记，再展开上方设备列表撤销旧绑定。撤销后该设备的笔记会从收件箱隐藏。</p>
    <h3>内网收件箱 · {data?.items.length??0} 篇</h3>
    <button className="library-link" disabled={busy} onClick={()=>void run("list")}>{busy?"读取中…":"刷新收件箱"}</button>
    {status && <p role="alert">{status}</p>}
    {data && !data.items.length && <p>还没有收到笔记。</p>}
    {data?.items.map(i=><details key={i.event}>
      <summary>{i.title} · 第 {i.revision} 版</summary>
      <small>{data.devices.find(d=>d.source===i.source)?.name} · 仅预览</small>
      <p className="story-body">{i.preview}{i.preview.length===350?"…":""}</p>
    </details>)}
  </section>;
  return (
    <section className="scope-editor production">
      <h3>设备收件箱</h3>
      <p>
        让电脑或 NAS
        主动投递已授权的笔记。收到文章不会自动制作。撤销设备会阻止后续投递和新制作，已有节目保留。
      </p>
      <fieldset disabled={busy}>
        <label className="keybox">
          设备或频道名称
          <input
            type="text"
            value={name}
            maxLength={64}
            placeholder="例如，书房的阅读笔记"
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <div className="permit">
          <button
            className="action-pill"
            disabled={!name.trim()}
            onClick={() => void run("invite", { name })}
          >
            获取配对码
          </button>
          <button className="library-link" onClick={() => void run("list")}>
            刷新设备与收件箱
          </button>
        </div>
        <span role="status">{status}</span>
        {code && <code style={{ userSelect: "all", overflowWrap: "anywhere" }}>{code}</code>}
        {data?.devices.map((d) => {
          const voice = d.voice === provider,
            edit = !!model && d.editor === model;
          return (
            <details key={d.source}>
              <summary>
                {d.name} · {d.paired ? "已连接" : "等待配对"}
              </summary>
              {d.paired && (
                <>
                  <label>
                    <input
                      type="checkbox"
                      checked={voice}
                      onChange={() => void run("permit", { source: d.source, voice: !voice, edit })}
                    />
                    允许 {provider} 合成所选文章
                  </label>
                  <label>
                    <input
                      type="checkbox"
                      checked={edit}
                      disabled={!model}
                      onChange={() => void run("permit", { source: d.source, voice, edit: !edit })}
                    />
                    允许 {model ?? "已配置并开启的模型"} 编辑
                  </label>
                </>
              )}
              <button className="library-link" onClick={() => void run("revoke", { source: d.source })}>
                撤销设备
              </button>
              {data.items
                .filter((i) => i.source === d.source)
                .map((i) => (
                  <details key={i.event}>
                    <summary>
                      {i.extent === "full" ? "全文" : "摘要"} · {i.title} · 第 {i.revision} 版
                    </summary>
                    <p className="story-body">
                      {i.preview}
                      {i.preview.length === 350 ? "…" : ""}
                    </p>
                    <button
                      className="action-pill"
                      disabled={i.produced || !i.allow_voice || !voice}
                      onClick={() => void run("produce", { event: i.event })}
                    >
                      {i.produced
                        ? "已入队或已生成"
                        : !i.allow_voice
                          ? "采集端未授权语音"
                          : !voice
                            ? "请先授权语音"
                            : (edit && i.allow_edit ? "AI 编辑后" : "原文") + "合成此篇"}
                    </button>
                  </details>
                ))}
            </details>
          );
        })}
      </fieldset>
    </section>
  );
}
