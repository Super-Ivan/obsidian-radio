import {useState,type FormEvent} from "react";

export function RadioAccess(){
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState("");
  async function run(action:string,data:Record<string,string>={}){
    if(busy)return;
    setBusy(true);setMessage("");
    try{
      const r=await fetch("/auth/"+action,{method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify(data),redirect:"error"});
      if(r.status===204||r.status===401){
        if(r.status===204&&action==="password")alert("口令已修改。请在所有浏览器使用新口令登录。");
        location.reload();
        return;
      }
      setMessage((await r.json().catch(()=>null))?.message||"操作没有完成，请刷新后重试。");
    }catch{setMessage("连接中断，请刷新后确认登录状态。")}
    finally{setBusy(false)}
  }
  function change(e:FormEvent<HTMLFormElement>){
    e.preventDefault();
    const form=e.currentTarget, values=new FormData(form);
    const password=String(values.get("current")), next=String(values.get("next"));
    if(next!==values.get("again"))return setMessage("两次输入的新口令不一致。");
    if([...next].length<6)return setMessage("新口令至少需要 6 个字符。");
    form.reset();void run("password",{password,next});
  }
  return <section className="scope-editor production">
    <h3>登录与安全</h3>
    <div style={{display:"flex",gap:12,flexWrap:"wrap"}}>
      <button className="library-link" disabled={busy} onClick={()=>void run("logout")}>退出此浏览器</button>
      <button className="library-link" disabled={busy} onClick={()=>{
        if(confirm("所有浏览器都将退出，包括当前设备。已配对的投递设备不受影响。"))void run("revoke-all");
      }}>退出所有浏览器</button>
    </div>
    <details onToggle={e=>{if(!e.currentTarget.open){e.currentTarget.querySelector("form")?.reset();setMessage("")}}}>
      <summary>修改电台口令</summary>
      <p>至少 6 个字符，建议使用更长的独立口令。修改后所有浏览器都需要重新登录。FeedBridge 管理口令和设备配对不变。</p>
      <form onSubmit={change} style={{display:"grid",gap:12}}>
        <label className="keybox">当前口令<input required type="password" name="current" autoComplete="current-password"/></label>
        <label className="keybox">新口令<input required type="password" name="next" autoComplete="new-password"/></label>
        <label className="keybox">确认新口令<input required type="password" name="again" autoComplete="new-password"/></label>
        <button className="action-pill" disabled={busy}>保存并重新登录</button>
      </form>
    </details>
    <p role="status">{message}</p>
  </section>;
}
