import { useEffect, useState } from "react";
import { PreviewFeeds } from "./preview-feeds";
import { api } from "../lib/api";

export function OfflineSettings({pairing}:{pairing?: React.ReactNode}){
  const [pin,setPin]=useState("");
  useEffect(()=>{
    api.certificate().then(x=>setPin(x.fingerprint)).catch(()=>setPin("读取失败，请刷新后重试。"));
  },[]);
  return <div style={{display:"grid",gap:12,overflowWrap:"anywhere",minWidth:0}}>
    <h3>从 NAS 投递笔记</h3>
    <p>复制后打开飞牛 FeedBridge 或下方独立工作台，解锁并粘贴，核对目标后确认绑定。每个工作台请单独生成，绑定不会发送笔记。</p>
    {pairing}
    <a style={{display:"flex",alignItems:"center",justifyContent:"center",minHeight:48,textDecoration:"none"}} className="action-pill" target="_blank" rel="noopener" href="/sender/">打开 FeedBridge 工作台 ↗</a>
    <details>
      <summary>连接地址、证书与 Windows 工具</summary>
      <p>电台地址含端口 · <code>{location.origin}</code></p>
      <p>证书 SHA-256 · <code style={{userSelect:"all"}}>{pin||"读取中…"}</code></p>
      <p>请与管理员提供的指纹核对。配对后设备使用 Ed25519 签名。第三方客户端配对和投递分别使用以下接口。</p>
      <p><code>{location.origin}/settings/bridge/v1/pair</code></p>
      <p><code>{location.origin}/settings/bridge/v1/events</code></p>
      <p>Windows「电台单篇投递」使用内置证书，首次确认时输入新版电台密码自动配对，无需另取配对码。</p>
    </details>
    <PreviewFeeds/>
  </div>;
}
