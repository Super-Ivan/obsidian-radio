import {it,vi,expect} from "vitest";
import {mkdtempSync,writeFileSync,rmSync,mkdirSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createInMemoryDb} from "@obsidian-radio/db/src/index";
import {auditionText} from "@obsidian-radio/core/src/audition";
import {buildApp} from "./app";
import * as worker from "@obsidian-radio/worker/src/worker";

it("isolates the fixed audition by provider, preset and voice, including fallback and retry",async()=>{
  const db=createInMemoryDb(),storageRoot=mkdtempSync(join(tmpdir(),"director-"));
  vi.stubEnv("TTS_PROVIDER","edge");
  vi.stubEnv("FFMPEG_BIN","no-such-ffmpeg-for-radio");
  const app=await buildApp({db,storageRoot});
  try{
    const login=await app.inject({method:"POST",url:"/auth/login",payload:{password:"change-me"}});
    const headers={cookie:"session="+login.cookies[0].value};
    const preview=(fields:object={})=>app.inject({method:"POST",url:"/media/voice-preview",headers,
      payload:{voiceId:"zh-CN-YunxiNeural",consent:"edge",sample:"director",direction:"story",text:"不可传输",...fields}});
    const spy=vi.spyOn(worker,"createConfiguredSynthesizer").mockReturnValue(async input=>{
      expect(input.scriptText).toBe(auditionText);
      expect(input.summary).toBe(auditionText);
      if (!input.direction) {
        expect(input.segments.map(segment=>segment.text)).toEqual(auditionText.split("\n\n"));
        expect(input.segments[0]).toMatchObject({rate:"-3%",pitch:"+8Hz"});
        expect(input.segments[1].rate).toBe("-1%");
      }
      if(input.direction==="brief")throw Error("private failure detail");
      mkdirSync(join(storageRoot,"audio"),{recursive:true});
      writeFileSync(join(storageRoot,"audio",input.programId+".mp3"),"fixture");
      return {audioUrl:"fixture",fallback:input.direction==="calm"?"响度复测失败，请试听确认":undefined};
    });
    expect((await preview({consent:"deepseek"})).statusCode).toBe(403);
    expect((await preview({direction:"invalid"})).statusCode).toBe(400);
    expect((await app.inject({method:"POST",url:"/generate",headers,payload:{mode:"interactive",direction:"invalid"}})).statusCode).toBe(400);
    expect(spy).not.toHaveBeenCalled();
    const story=(await preview()).json();
    expect(story.fallback).toContain("FFmpeg");
    expect((await preview()).json()).toEqual(story);
    expect(spy).toHaveBeenCalledTimes(1);
    const calm=(await preview({direction:"calm"})).json();
    expect(calm.audioUrl).not.toEqual(story.audioUrl);
    expect(calm.fallback).toContain("响度复测失败");
    expect((await preview({direction:"calm"})).json()).toEqual(calm);
    expect((await preview({voiceId:"zh-CN-XiaoxiaoNeural"})).json().audioUrl).not.toEqual(story.audioUrl);
    const failed=await preview({direction:"brief"});
    expect(failed.statusCode).toBe(502);
    expect(failed.body).not.toContain("private");
    await preview({direction:"brief"});
    expect(spy).toHaveBeenCalledTimes(5);
    const plain = await preview({direction:undefined});
    expect(plain.statusCode).toBe(200);
    expect(plain.json().audioUrl).toContain("preview-director-v3-edge-zh-CN-YunxiNeural-plain");
    vi.stubEnv("TTS_PROVIDER","deepseek");
    vi.stubEnv("DEEPSEEK_API_KEY","");
    expect((await preview({voiceId:"tide",consent:"deepseek"})).statusCode).toBe(503);
  }finally{
    vi.restoreAllMocks();vi.unstubAllEnvs();
    await app.close();db.close();rmSync(storageRoot,{recursive:true,force:true});
  }
});
