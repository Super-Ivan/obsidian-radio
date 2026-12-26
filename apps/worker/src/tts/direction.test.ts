import {describe,it,expect} from "vitest";
import {createInMemoryDb,createRepositories} from "@obsidian-radio/db/src/index";
import {voiceProvider} from "@obsidian-radio/core/src/editor";
import {readFileSync,mkdtempSync,rmSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {planDirection,pronunciation} from "./direction";
import {directedBatches} from "./directed-batches";
import {auditionText} from "@obsidian-radio/core/src/audition";
import {countBillableCharacters,splitIntoBatches} from "./deepseek";
import {trimJoinPadding,createSpawnFfmpegRunner,isFfmpegAvailable} from "./audio-post";
import {createDeepSeekSynthesizer,runGenerationCycle} from "../worker";

const scriptText="你知道吗？\n2026年，RSS 阅读量提升了 3.5%。\n给自己留一分钟。";
describe("direction",()=>{
  it("separates the rain reversal and spends at most one extra body request",()=>{
    const plan=planDirection(auditionText,"story");
    expect(plan).toHaveLength(4);
    expect(plan[2]).toMatchObject({turn:true,text:"不过，最受欢迎的那一期，只有雨声。",rate:"-12%",volume:"-9%"});
    expect(directedBatches(auditionText,"story")).toEqual(plan);
    for(const copies of [10,150,300]){
      const raw=(auditionText+"\n").repeat(copies);
      const cues=planDirection(raw,"story");
      const requests=directedBatches(raw,"story");
      const regular=splitIntoBatches(cues.slice(1,-1).map(c=>c.text));
      expect(cues.filter(c=>c.turn)).toHaveLength(1);
      expect(requests.length).toBeLessThanOrEqual(regular.length+3);
      expect(requests.map(c=>c.text).join("").replace(/\s/g,"")).toBe(cues.map(c=>c.text).join("").replace(/\s/g,""));
    }
  });

  it("limits padding at joins without removing quiet clips or internal pauses",()=>{
    const pcm=Buffer.alloc(48000);
    expect(trimJoinPadding(pcm,24000)).toHaveLength(48000);
    pcm.writeInt16LE(-100,23998);
    expect(trimJoinPadding(pcm,24000)).toEqual(pcm.subarray(0,24000+5760));
  });

  it("paces the same script differently and preserves ambiguous identifiers",()=>{
    const [brief,calm]=(["brief","calm"] as const).map(p=>planDirection(scriptText,p));
    expect(brief.map(x=>x.phase)).toEqual(["open","body","close"]);
    expect(brief[1].text).toContain("二零二六年");
    expect(brief[1].text).toContain("R S S");
    expect(brief[1].text).toContain("百分之3点五");
    expect(brief[0].pauseMs).toBeLessThan(calm[0].pauseMs);
    expect(parseFloat(brief[1].rate)).toBeGreaterThan(parseFloat(calm[1].rate));
    expect(calm[2].pauseMs).toBe(0);
    const raw="https://example.org/API NAS-file -3.5% AI42 x@RSS.example";
    expect(pronunciation(raw)).toBe(raw);
  });

  it("bounds provider units even for one oversized lead and groups hard-wrapped lists",()=>{
    const batches=directedBatches("春".repeat(12000),"calm");
    expect(batches.every(b=>countBillableCharacters(b.text)<=9000)).toBe(true);
    expect(batches.map(b=>b.text).join("").replace(/\s+/g,"")).toBe("春".repeat(12000));
    expect(planDirection("短行\n".repeat(200),"brief").length).toBeLessThan(30);
  });

  it("routes authorized content through the director, preserves the transcript and surfaces fallback",async()=>{
    const db=createInMemoryDb();
    try{
      const repo=createRepositories(db);
      await repo.generations.queue({
        ownerId:"demo",mode:"interactive",title:"练习",summary:"",status:"queued",audioUrl:null,
        payload:{mode:"interactive",direction:"story",consent:voiceProvider(),uploads:[{id:"test",content:scriptText}]}
      });
      const result=await runGenerationCycle(repo,"demo",{synthesizeProgramAudio:async input=>{
        expect(input.direction).toBe("story");
        expect(input.segments).toEqual(planDirection(input.scriptText,"story"));
        return {audioUrl:"/media/audio/example.mp3",fallback:"未添加额外停顿"};
      }});
      expect(result?.status).toBe("completed");
      const [program]=await repo.programs.listByOwner("demo");
      expect(program.transcript?.fullScript).toContain("3.5%");
      expect(program.summary).toContain("未添加额外停顿");
    }finally{db.close()}
  });

  it.runIf(isFfmpegAvailable())("uses only supported provider fields and renders real tempo and loudness filters",async()=>{
    const storageRoot=mkdtempSync(join(tmpdir(),"direction-"));
    const calls:string[]=[];
    const filters:string[]=[];
    const run=createSpawnFfmpegRunner();
    const mock=new Int16Array(24000);
    for(let i=0;i<mock.length;i++)mock[i]=Math.round(2000*Math.sin(i*.05));
    try{
      const speak=createDeepSeekSynthesizer({
        env:{TTS_PROVIDER:"deepseek",DEEPSEEK_API_KEY:"test-key"},storageRoot,
        logger:()=>{},
        fetchImpl:async(_,req)=>{
          calls.push(req.body);
          return {ok:true,status:200,arrayBuffer:async()=>mock.buffer};
        },
        ffmpegRunner:async args=>{filters.push(args.join(" "));return run(args)}
      });
      await speak({scriptText,title:"练习",summary:"",voice:"stella",direction:"story",segments:[{text:scriptText}],programId:"demo"});
      expect(calls).toHaveLength(3);
      for(const body of calls)expect(JSON.parse(body)).toEqual({voice_id:"stella",format:"pcm",text:expect.any(String)});
      expect(filters.join(" ")).toContain("atempo=0.96");
      expect(filters.join(" ")).toContain("volume=0.97");
      expect(filters.join(" ")).toContain("loudnorm=");
      expect(readFileSync(join(storageRoot,"audio/demo.mp3")).length).toBeGreaterThan(50000);
    }finally{rmSync(storageRoot,{recursive:true,force:true})}
  });
});
