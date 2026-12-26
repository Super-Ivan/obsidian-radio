import {useState} from "react";
import {auditionText} from "@obsidian-radio/core/src/audition";
import {planDirection, type Direction} from "@obsidian-radio/core/src/direction";
import {api, type AvailableVoice, type TtsProvider} from "../lib/api";
import {useAuth} from "../lib/auth-context";
import "./voice-director.css";

const presets = [
  [undefined,"原声","沿用原有朗读方式，保留原稿的标点和读法。"],
  ["story","故事","首句稍慢，转折处留一口气，尾句放轻。"],
  ["brief","简报","开场直接，正文紧凑，遇到数字稍微放慢。"],
  ["calm","夜读","放慢语速，拉开段落间距，最后一句轻轻落下。"]
] as const;
type Props = {
  voice:string; voices:AvailableVoice[]; provider:TtsProvider; value?:Direction;
  onChange:(value?:Direction)=>void; onVoice:(voice:string)=>void; disabled:boolean;
};

export function VoiceDirector({voice,voices,provider,value,onChange,onVoice,disabled}:Props){
  const {reportAuthError}=useAuth();
  const [busy,setBusy]=useState(false);
  const [clip,setClip]=useState<{key:string;url?:string;notice?:string}>();
  const key=[voice,provider,value].join("/");
  const current=clip?.key===key?clip:undefined;
  const deep=provider==="deepseek";
  const suggested=value==="brief"?(deep?"tide":"zh-CN-YunyangNeural"):
    value==="calm"?(deep?"stella":"zh-CN-XiaoxiaoNeural"):(deep?"tide":"zh-CN-YunxiNeural");
  const recommendation=voices.find(v=>v.id===suggested);
  const cues=value?planDirection(auditionText,value):[];
  const steps = cues.map((cue,i)=>({
    ...cue, label:cue.turn?"转折":i===0?"开场":i===cues.length-1?"收尾":"展开"
  }));
  async function listen(){
    setBusy(true);setClip(undefined);
    try{
      const result=await api.audition(voice,provider,value);
      setClip({key,url:result.audioUrl,notice:result.fallback});
    }catch(e){
      if(e instanceof Error && "status" in e && e.status===401)reportAuthError();
      else setClip({key,notice:e instanceof Error?e.message:"试听失败，请稍后重试。"});
    }finally{setBusy(false)}
  }
  return <fieldset className="director" disabled={busy||disabled} aria-label="节目演绎">
    <div className="director-options">
      {presets.map(([id,label])=><button type="button" key={label} aria-pressed={id===value} onClick={()=>onChange(id)}>{label}</button>)}
    </div>
    <p>{presets.find(([id])=>id===value)?.[2]}</p>
    {value&&recommendation&&recommendation.id!==voice&&
      <button type="button" className="director-switch" onClick={()=>onVoice(suggested)}>换用建议音色 · {recommendation.label}</button>}
    <div className="director-score">
      <strong>同稿试听 · 城市醒来的声音</strong>
      <blockquote>{auditionText.split("\n")[0]}</blockquote>
      {value&&<div className="director-steps" aria-label="短稿节奏参考">
        {steps.map((cue,i)=>{
          return <div key={i}><span>{cue.label}</span><b><small>语速 </small>{cue.rate}</b>
            <small>{cue.pauseMs?"停 "+cue.pauseMs+" 毫秒":"轻收"}</small></div>;
        })}
      </div>}
      {steps.filter(s=>s.turn).map(s=><p className="director-turn" key={s.text}>转折放轻 · {s.text}</p>)}
      <details><summary>查看试听稿{value?"与读法":""}</summary>
        <p>{value?cues.map(c=>c.text).join("\n"):auditionText}</p>
      </details>
    </div>
    <small>{deep?"DeepSeek 按段合成，后期调整节奏和力度，可能产生多次计费。":"Edge 逐段控制语速与力度，缺少 FFmpeg 时仅保留读音与原生节奏。"}
      点击试听只提交固定短稿，不发送笔记。{value?"节奏为目标值，实际停顿随发音而变。":""}</small>
    <button type="button" className="director-listen" disabled={!voice} onClick={()=>void listen()}>
      {busy?"正在准备试听…":"试听"+presets.find(([id])=>id===value)?.[1]+" · "+(deep?"DeepSeek":"Edge")}
    </button>
    {current?.url&&<audio aria-label="短稿试听" controls autoPlay src={current.url}
      onPlay={event=>{for(const audio of document.querySelectorAll("audio"))if(audio!==event.currentTarget&&!audio.paused)audio.pause()}}
      onError={()=>setClip({key,notice:"试听音频无法播放，请重新试听。"})}/>}
    {current?.notice&&<p role="status">{current.notice}</p>}
  </fieldset>;
}
