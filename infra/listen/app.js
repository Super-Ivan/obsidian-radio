const el=id=>document.getElementById(id);
const audio=document.querySelector("audio");
const seek=el("seek");
const prefix="/radio/";
const key="obsidian.listen.v1";
let tracks=[],current=-1,resume=0,positions={},revision=0,checkTimer;
const clock=s=>Math.floor(s/60)+":"+String(Math.floor(s%60)).padStart(2,"0");
function say(message){el("message").textContent=message}
function request(path,options={}){
  const controller=new AbortController();
  const timeout=setTimeout(()=>controller.abort(),8000);
  return fetch(prefix+path,{credentials:"same-origin",cache:"no-store",redirect:"error",signal:controller.signal,...options})
    .finally(()=>clearTimeout(timeout));
}
function position(id){
  const s=positions[id];
  return Number.isFinite(s)&&s>0?s:0;
}
function save(){
  if(current<0)return;
  const track=tracks[current];
  if(audio.readyState&&Number.isFinite(audio.currentTime)){
    positions[track.id]=audio.ended?0:audio.currentTime;
  }
  try{localStorage.setItem(key,JSON.stringify({last:track.id,positions}))}
  catch{say("浏览器未允许保存进度，关闭后可能无法续听。")}
}
function refreshList(){
  tracks.forEach(({id,duration},i)=>{
    const row=el("tracks").children[i];
    row.setAttribute("aria-current",String(current===i));
    const saved=position(id);
    row.lastChild.textContent=saved?"听至 "+clock(saved):clock(duration);
  });
}
function progress(){
  if(current<0)return;
  const t=audio.readyState?audio.currentTime:resume;
  seek.value=t;
  el("time").textContent=clock(t);
  seek.setAttribute("aria-valuetext",clock(t));
}
function choose(i,start){
  if(i<0||i>=tracks.length)return;
  if(current!==i){
    save();
    audio.pause();
    current=i;
    const track=tracks[i];
    resume=Math.min(position(track.id),track.duration);
    audio.src=prefix+"audio/"+track.id;
    audio.load();
    el("position").textContent="第 "+(i+1)+" 期 / 共 "+tracks.length+" 期";
    el("title").textContent=track.title;
    el("duration").textContent=clock(track.duration);
    el("prev").disabled=i===0;
    el("next").disabled=i===tracks.length-1;
    seek.max=track.duration;
    seek.disabled=true;
    el("play").textContent=resume?"续听":"播放";
    say("");
    refreshList();progress();
  }
  if(start)play();
}
async function play(){
  const i=current;
  try{await audio.play();say("")}
  catch(e){if(i===current&&i>=0&&e.name!=="AbortError")say("播放未开始，请重新点击播放或刷新页面。")}
}
audio.onloadedmetadata=()=>{
  if(current<0)return;
  if(resume>0&&resume<audio.duration)audio.currentTime=resume;
  seek.disabled=false;
  progress();
};
audio.onplay=()=>{el("play").textContent="暂停"};
audio.onpause=()=>{if(current>=0&&audio.paused&&audio.readyState){el("play").textContent="播放";save();refreshList()}};
audio.ontimeupdate=progress;
audio.onended=()=>{save();refreshList()};
audio.onerror=()=>{if(current>=0){say("音频暂时无法读取，请检查网络或重新登录。");check()}};
seek.oninput=()=>{audio.currentTime=Number(seek.value);progress()};
seek.onchange=()=>{save();refreshList()};
el("back").onclick=()=>{audio.currentTime=Math.max(0,audio.currentTime-10)};
el("next10").onclick=()=>{audio.currentTime=Math.min(Number(seek.max),audio.currentTime+10)};
el("play").onclick=()=>audio.paused?play():audio.pause();
el("prev").onclick=()=>choose(current-1,true);
el("next").onclick=()=>choose(current+1,true);
el("forget").onclick=()=>{
  if(!confirm("清除本浏览器中这四期节目的播放进度？"))return;
  audio.pause();resume=0;audio.currentTime=0;positions={};
  try{localStorage.removeItem(key)}catch{}
  refreshList();progress();say("已清除播放进度。");
};
function lock(message){
  revision++;clearTimeout(checkTimer);save();current=-1;tracks=[];
  audio.pause();audio.removeAttribute("src");audio.load();
  el("tracks").replaceChildren();el("title").textContent="";
  el("library").hidden=el("player").hidden=el("exit").hidden=true;
  el("login").hidden=false;el("key").value="";say(message);
}
async function check(){
  const version=++revision;
  clearTimeout(checkTimer);
  try{
    const response=await request("programs");
    if(version!==revision)return;
    if(response.status===401)return lock(current<0?"":"播放授权已失效，请重新输入播放口令。");
    if(!response.ok)throw Error();
    const {programs,expiresAt}=await response.json();
    if(version!==revision)return;
    if(current<0){
      tracks=programs;
      let last;
      try{
        const data=JSON.parse(localStorage.getItem(key));
        if(data?.positions&&typeof data.positions==="object"){positions=data.positions;last=data.last}
      }catch{}
      el("login").hidden=true;
      el("library").hidden=el("player").hidden=el("exit").hidden=false;
      for(const [i,track] of tracks.entries()){
        const row=document.createElement("button");
        const name=document.createElement("span");
        name.textContent=track.title;
        row.append(name,document.createElement("small"));
        row.onclick=()=>choose(i,true);
        el("tracks").append(row);
      }
      choose(Math.max(0,tracks.findIndex(t=>t.id===last)),false);
    }
    checkTimer=setTimeout(check,Math.min(10000,Math.max(1000,expiresAt-Date.now())));
  }catch{if(version===revision)lock("暂时无法验证播放权限，请检查连接后重试。")}
}
el("login").onsubmit=async e=>{
  e.preventDefault();
  const input=el("key"),button=e.target.querySelector("button");
  button.disabled=true;
  const body=JSON.stringify({key:input.value.trim()});
  input.value="";
  try{
    const res=await request("session",{method:"POST",headers:{"Content-Type":"application/json"},body});
    if(res.status===204)await check();
    else say(res.status===429?"尝试次数过多，请稍后再试。":res.status===401?"播放口令无效或已撤销，请核对。":"登录失败，请从阅读页重新进入。");
  }catch{say("无法连接电台，请检查网络。")}
  finally{button.disabled=false}
};
el("exit").onclick=async()=>{
  lock("正在退出…");
  try{if((await request("session",{method:"DELETE"})).status!==204)throw Error();say("已退出播放。")}
  catch{say("未能确认服务器已退出，请恢复网络后刷新并重试。")}
};
window.addEventListener("pagehide",()=>{save();audio.pause()});
window.addEventListener("pageshow",e=>{if(e.persisted)check()});
document.addEventListener("visibilitychange",()=>{if(document.hidden)save();else if(current>=0)check()});
setInterval(()=>{if(current>=0&&!audio.paused){save();refreshList()}},5000);
check();
