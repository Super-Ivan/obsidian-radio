import {it,expect,vi} from "vitest";
import Fastify from "fastify";
import {createInMemoryDb,createRepositories} from "@obsidian-radio/db/src/index";
import {buildApp,type AppContext} from "./app";
import {parseFeed,registerFeeds} from "./rss";

const url="https://example.org/rss.xml";
const story=(id:number,title:string)=>`<item><guid>${id}</guid><title>${title}</title><category>feedbridge-v1:device:${id}:1:d:0:0</category><content:encoded>正文 ${id}</content:encoded></item>`;
const rss=(items:string)=>`<rss xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel><category>feedbridge-manual-v1:device</category>${items}</channel></rss>`;
it("decodes manual snapshot headlines exactly once without changing legacy feeds",()=>{
  const doc=rss(story(1,"&lt;专题&gt;")+story(2,"旅行 &amp;amp; 风景"));
  const parsed=parseFeed(doc,url);
  expect(parsed.stories.map(x=>x.title)).toEqual(["<专题>","旅行 &amp; 风景"]);
  expect(parsed.stories.every(x=>!!x.bridge && !x.summary)).toBe(true);
  const legacy=story(3,"&lt;b&gt;原有标题&lt;/b&gt;");
  expect(parseFeed("<rss><channel>"+legacy+"</channel></rss>",url).stories[0].title).toBe("原有标题");
  expect(parseFeed(rss(legacy).replace("manual-v1:device","manual-v1:other"),url).stories[0].title).toBe("原有标题");
  expect(parseFeed("<rss><channel>"+legacy.replace(/<category>.*?<\/category>/,"")+"</channel></rss>",url).stories[0].title).toBe("原有标题");
});
it("authenticates offline previews, caps unique items and leaves production and drafts unchanged",async()=>{
  const db=createInMemoryDb();
  const app=await buildApp({db,offlineFeeds:true});
  const repo=createRepositories(db);
  try{
    const path="/settings/rss";
    const xml=rss(Array.from({length:50},(_,i)=>story(i,"标题"+i)).join("")+story(1,"重复"));
    const payload={action:"previewFile",xml};
    expect((await app.inject({method:"POST",url:path,payload})).statusCode).toBe(401);
    const login=await app.inject({method:"POST",url:"/auth/login",payload:{password:"change-me"}});
    const headers={cookie:"session="+login.cookies[0].value};
    const send=(data:object)=>app.inject({method:"POST",url:path,payload:data,headers});
    await send({action:"add",url});
    expect((await send({action:"refresh",url})).statusCode).toBe(403);
    const result=await send(payload);
    expect(result.statusCode).toBe(200);
    expect(result.headers["cache-control"]).toBe("no-store");
    expect(result.json().total).toBe(50);
    expect(result.json().stories).toHaveLength(25);
    for(const bad of ["<!DOCTYPE rss>"+xml,"<rss/>","<html/>","文".repeat(670000),"<feed>"]){
      expect((await send({action:"previewFile",xml:bad})).statusCode).toBe(400);
    }
    const list=await app.inject({url:path+"?view=drafts",headers});
    expect(list.json()).toMatchObject({manual:false,feeds:[{url,stories:[]}]});
    expect(repo.preferences.get("default-user","feeds",[])).toEqual([]);
    expect(repo.preferences.get("other","offlineFeeds",[])).toEqual([]);
    expect((await send({action:"remove",url})).json()).toEqual([]);
  }finally{await app.close();db.close();}
});
it("manual refresh is explicit, restricted to saved addresses, and transient",async()=>{
  const app=Fastify();
  const db=createInMemoryDb();
  const repositories=createRepositories(db);
  const read=vi.fn(async(_u:URL)=>'<feed><entry><title>Atom</title><content>正文</content><link href="https://example.org/item"/></entry></feed>');
  registerFeeds(app,{ownerId:"test",repositories} as AppContext,read,"manual");
  const send=(action:string,value:string)=>app.inject({method:"POST",url:"/settings/rss",payload:{action,url:value}});
  try{
    for(const bad of ["http://example.org/","https://nas.local/","https://127.0.0.1/","https://user:password@example.org/","https://example.org/?token=abc"]){
      expect((await send("add",bad)).statusCode).toBe(400);
    }
    expect((await send("refresh",url)).statusCode).toBe(404);
    expect((await send("add",url)).statusCode).toBe(200);
    expect(read).not.toHaveBeenCalled();
    expect((await send("refresh",url)).json().stories[0]).toMatchObject({title:"Atom",text:"正文",link:""});
    expect(read).toHaveBeenCalledTimes(1);
    expect((await app.inject("/settings/rss?view=drafts")).json()).toMatchObject({manual:true,feeds:[{url,stories:[]}]});
    read.mockRejectedValueOnce(Error("secret"));
    const failed=await send("refresh",url);
    expect(failed.statusCode).toBe(400);
    expect(failed.body).not.toContain("secret");
    expect(repositories.preferences.get("test","feeds",[])).toEqual([]);
  }finally{await app.close();db.close();}
});
