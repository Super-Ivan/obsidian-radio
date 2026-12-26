import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createInMemoryDb, createRepositories } from "@obsidian-radio/db/src/index";
import { queueDailyGenerationIfNeeded } from "@obsidian-radio/worker/src/daily";
import { runGenerationCycle } from "@obsidian-radio/worker/src/worker";
import { buildApp } from "./app";
import { listChineseVoices, resolveDefaultVoice } from "./voices";

afterEach(() => vi.unstubAllEnvs());

it.each([
  ["edge", "tide", "zh-CN-liaoning-XiaobeiNeural", "zh-CN-liaoning-XiaobeiNeural"],
  ["edge", "stella", "invalid", "zh-CN-YunyangNeural"],
  ["deepseek", "zh-CN-YunxiNeural", " TIDE ", "tide"],
  ["deepseek", "zh-CN-XiaoyiNeural", "invalid", "stella"]
])("keeps manual and scheduled %s generation aligned after switching from %s", async (provider, saved, configured, expected) => {
  vi.stubEnv("TTS_PROVIDER", provider);
  vi.stubEnv("EDGE_TTS_VOICE", configured);
  vi.stubEnv("DEEPSEEK_TTS_VOICE", configured);
  vi.stubEnv("DEEPSEEK_API_KEY", "fixture-only");
  vi.stubEnv("ELIGIBLE_FOLDERS", "Notes");
  const ownerId = "default-user";
  vi.stubEnv("OBSIDIAN_RADIO_OWNER_ID", ownerId);
  const vaultRoot = mkdtempSync(join(tmpdir(), "radio-voice-"));
  const db = createInMemoryDb();
  const repositories = createRepositories(db);
  const app = await buildApp({ db, vaultRoot, auth: {password: "fiction-only"} });
  try {
    mkdirSync(join(vaultRoot, "Notes"));
    writeFileSync(join(vaultRoot,"Notes","sample.md"),"# 暮色\n\n#radio\n\n河岸上最后一只鸟飞走了。");
    await repositories.settings.put({ownerId, eligibleFolders:["Notes"], defaultMode:"daily",
      defaultVoice:saved, preferUnheardNotes:true});
    repositories.preferences.put(ownerId,"editor",{voiceProvider:provider, voiceFolders:["Notes"], editFolders:[]});
    const daily = await queueDailyGenerationIfNeeded({repositories,ownerId,vaultRoot,
      cronExpression:"0 7 * * *", timeZone:"Asia/Shanghai", now:new Date("2026-05-29T23:00:00Z")});
    expect(daily.status).toBe("queued");
    const login=await app.inject({method:"POST",url:"/auth/login",payload:{password:"fiction-only"}});
    const headers={cookie:"session="+login.cookies[0].value};
    const upload=await app.inject({method:"POST",url:"/uploads",headers,
      payload:{filename:"山林.md",content:"# 山林\n\n松针上落下清晨第一滴露水。"}});
    const submit=(voice?:string)=>app.inject({method:"POST",url:"/generate",headers,
      payload:{mode:"interactive",voice,consent:provider,uploadIds:[upload.json().upload.id]}});
    expect((await submit(saved)).statusCode).toBe(400);
    expect((await submit()).statusCode).toBe(202);
    const jobs=await repositories.jobs.listQueued(ownerId);
    expect(jobs).toHaveLength(2);
    for(const job of jobs)expect(job.payload).toMatchObject({voice:expected,settings:{defaultVoice:expected}});
    expect((await app.inject({url:"/settings",headers})).json().defaultVoice).toBe(expected);
    expect(listChineseVoices().map(v=>v.id)).toContain(expected);
    const heard: (string|undefined)[]=[];
    for(const _job of jobs)await runGenerationCycle(repositories,ownerId,{synthesizeProgramAudio:async ({voice})=>{
      heard.push(voice);
      return {audioUrl:"/media/audio/test.mp3"};
    }});
    expect(heard).toEqual([expected,expected]);
    expect((await repositories.settings.get(ownerId)).defaultVoice).toBe(saved);
  } finally {
    await app.close();
    db.close();
    rmSync(vaultRoot,{recursive:true,force:true});
  }
});

it("keeps valid user choices and excludes non-Chinese environment overrides from the Mandarin catalog",()=>{
  vi.stubEnv("TTS_PROVIDER","edge");
  vi.stubEnv("EDGE_TTS_VOICE","en-US-JennyNeural");
  expect(resolveDefaultVoice("zh-CN-YunxiNeural")).toBe("zh-CN-YunxiNeural");
  expect(resolveDefaultVoice("tide")).toBe("zh-CN-YunyangNeural");
  expect(listChineseVoices().every(v=>v.id.startsWith("zh-"))).toBe(true);
});
