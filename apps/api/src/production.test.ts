import {afterEach,expect,it,vi} from "vitest";
import {createInMemoryDb,createRepositories} from "@obsidian-radio/db/src/index";
import {runGenerationCycle} from "@obsidian-radio/worker/src/worker";
import {buildApp} from "./app";
import {parseFeed,feedUrl,isPublic,reconcileFeed} from "./rss";
import {defaults} from "@obsidian-radio/core/src/editor";

afterEach(()=>{vi.unstubAllGlobals();vi.unstubAllEnvs();});
const xml="<rss><channel><title>知识频道</title><item><title>短文</title><description><![CDATA[<p>关于宇宙 &amp; 探索的文章</p>]]></description></item></channel></rss>";
const url="https://example.com/feed.xml";
it("reads plain RSS and Atom content, ignores empty entries and rejects DTD",()=>{
  const feed=parseFeed(xml,url);
  expect(feed.stories[0]).toMatchObject({title:"短文",text:"关于宇宙 & 探索的文章",summary:true});
  expect(parseFeed('<feed><entry><title>A</title><content>Text</content><link href="https://example.com/a"/></entry></feed>',url).stories[0]).toMatchObject({text:"Text",link:"https://example.com/a",summary:false});
  expect(()=>parseFeed("<!DOCTYPE rss>"+xml,url)).toThrow();
});
it("does not accept internal addresses or credentialed feeds",()=>{
  for(const u of ["http://example.com","https://user:pw@example.com","https://127.0.0.1","https://[::1]"]) expect(()=>feedUrl(u)).toThrow();
  for(const ip of ["127.0.0.1","10.1.2.3","169.254.169.254","192.168.1.1","100.64.0.1","::1"])expect(isPublic(ip)).toBe(false);
  expect(isPublic("1.1.1.1")).toBe(true);
});
it.each(["ok","disabled","denied","failed","revoked"])("RSS → authorization → editor → synthesis (%s)",async mode=>{
  vi.stubEnv("TTS_PROVIDER","edge");
  vi.stubEnv("RADIO_EDITOR_SECRET","A".repeat(40));
  const db=createInMemoryDb();
  const repo=createRepositories(db);
  const app=await buildApp({db});
  try {
    const feed=parseFeed(xml,url);
    repo.preferences.put("default-user","feeds",[feed]);
    expect(repo.preferences.get("other","feeds",[])).toEqual([]);
    expect((await app.inject({url:"/settings/rss"})).statusCode).toBe(401);
    const login=await app.inject({method:"POST",url:"/auth/login",payload:{password:"change-me"}});
    const headers={cookie:"session="+login.cookies[0].value};
    const policy={...defaults,enabled:mode!=="disabled",editRss:mode!=="denied",apiKey:"test-only-value"};
    const save=await app.inject({method:"PUT",url:"/settings/editor",headers,payload:policy});
    expect(save.statusCode).toBe(200);
    expect(save.json().configured).toBe(true);
    expect(save.body).not.toContain(policy.apiKey);
    expect(JSON.stringify(repo.preferences.get("default-user","editor",defaults))).not.toContain(policy.apiKey);
    const enqueue=(consent:string)=>app.inject({method:"POST",url:"/generate",headers,payload:{mode:"interactive",direction:"story",consent,storyId:feed.stories[0].id}});
    expect((await enqueue("deepseek")).statusCode).toBe(403);
    expect((await enqueue("edge")).statusCode).toBe(202);
    expect((await enqueue("edge")).statusCode).toBe(409);
    if(mode==="revoked")repo.preferences.put("default-user","editor",defaults);
    const edited="这是经过编辑的自然口播文稿，欢迎收听。";
    const fetcher=vi.fn(async()=>new Response(JSON.stringify({choices:[{finish_reason:"stop",message:{content:edited}}]}),{status:mode==="failed"?503:200}));
    vi.stubGlobal("fetch",fetcher);
    await runGenerationCycle(repo,"default-user",{synthesizeProgramAudio:async({scriptText,direction})=>{
      expect(direction).toBe("story");
      if(mode==="ok")expect(scriptText).toBe(edited);
      else expect(scriptText).toContain("宇宙");
      return {audioUrl:"/media/audio/test.mp3"};
    }});
    expect(fetcher).toHaveBeenCalledTimes(["ok","failed"].includes(mode)?1:0);
    const program=(await repo.programs.listByOwner("default-user"))[0];
    expect(program.status).toBe("ready");
    if(mode==="ok")expect(program.transcript?.fullScript).toBe(edited);
  } finally {await app.close(); db.close();}
});

it("takes 25 distinct items after resolving a late update and retains a restrictive category",()=>{
  const item=(guid:number,date:number,body:string,categories="")=>
    "<item><title>T</title><guid>"+guid+"</guid><pubDate>"+new Date(date*1000).toUTCString()+
    "</pubDate>"+categories+"<description>"+body+"</description></item>";
  const doc=(items:string)=>"<rss><channel>"+items+"</channel></rss>";
  const before=parseFeed(doc(item(0,1,"old")),url).stories[0];
  const stories=parseFeed(doc(item(0,1,"old","<category>other</category><category>feedbridge-v1:a:b:1:d:0:0</category>")+
    Array.from({length:30},(_,i)=>item(i+1,i+2,"sample"+i)).join("")+item(0,99,"new")),url).stories;
  expect(stories).toHaveLength(25);
  expect(stories[0]).toMatchObject({itemId:before.itemId,text:"new",bridge:expect.stringContaining("feedbridge-v1:")});
  expect(stories[0].id).not.toEqual(before.id);
  expect(new Set(stories.map(s=>s.itemId)).size).toBe(25);
});
it("uses FeedBridge revisions within a second and preserves escaped full text and paragraphs",()=>{
  const entry=(rev:number,body:string)=>'<item><guid>same</guid><title>full</title><category>other</category>'+
    '<category>feedbridge-v1:a:b:'+rev+':d:0:0</category><description>excerpt</description>'+
    '<content:encoded><![CDATA['+body+']]></content:encoded></item>';
  const long="&amp;".repeat(30000)+"<br/><br/>尾声";
  for(const items of [entry(1,"old")+entry(2,long),entry(2,long)+entry(1,"old")]){
    const feed=parseFeed("<rss><channel>"+items+"</channel></rss>",url);
    expect(feed.stories).toHaveLength(1);
    expect(feed.stories[0].bridge).toContain(":2:");
    expect(feed.stories[0].summary).toBe(false);
    expect(feed.stories[0].text.endsWith("\n\n尾声")).toBe(true);
    expect(feed.stories[0].text.length).toBe(30004);
  }
});

it("retains preview restrictions after restart, ignores stale copies and drops withdrawn entries",()=>{
  const snapshot=(revision:number,body:string)=>parseFeed("<rss><channel><item><guid>p</guid><title>note</title>"+
    (revision?"<category>feedbridge-v1:a:b:"+revision+":d:0:0</category>":"")+
    "<description>"+body+"</description></item></channel></rss>",url);
  const current=JSON.parse(JSON.stringify(snapshot(2,"v2")));
  expect(reconcileFeed(current,snapshot(1,"old")).stories[0].text).toBe("v2");
  expect(reconcileFeed(current,snapshot(0,"mirror")).stories[0].bridge).toBeTruthy();
  expect(reconcileFeed(current,snapshot(3,"v3")).stories[0].text).toBe("v3");
  expect(reconcileFeed(current,parseFeed("<rss><channel/></rss>",url)).stories).toEqual([]);
});
