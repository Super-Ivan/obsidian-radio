import { build } from "esbuild";
import { cp } from "node:fs/promises";
import { mkdirSync,copyFileSync,readFileSync,writeFileSync } from "node:fs";
import {resolve} from "node:path";
const out=resolve(process.argv[2]);
mkdirSync(out,{recursive:true});
for(const [name,entry] of [["install","infra/p4/install.ts"],["radio","apps/api/src/app.ts"],["collector","tools/feedbridge/bridge.mjs"]]){
  await build({entryPoints:[entry],bundle:true,platform:"node",target:"node22",format:"esm",
    external:["better-sqlite3"],outfile:resolve(out,name+".mjs"),
    banner:{js:'import{createRequire as makeRequire}from"node:module";const require=makeRequire(import.meta.url);'}});
}
copyFileSync("tools/feedbridge/delivery.schema.json",resolve(out,"delivery.schema.json"));
// 保留异步复制。Windows CP936 下 Node 24.13.1 的递归 cpSync 会误解码中文父目录。
await cp("apps/web/dist",resolve(out,"web"),{recursive:true});
for(const name of ["index.html","ui.js"])copyFileSync("tools/feedbridge/nas/"+name,resolve(out,"sender-"+name));
const page=resolve(out,"web/index.html");
writeFileSync(page,readFileSync(page,"utf8").replace('<html lang="zh-CN">','<html lang="zh-CN" data-radio="offline">'));
for(const file of ["audio-check.mjs","serve.mjs","gateway.mjs","scan.mjs","verify.mjs","health.mjs","publish.mjs","guides.json"])
  copyFileSync(resolve("infra/p4",file),resolve(out,file));
copyFileSync("infra/p4/access/access.mjs",resolve(out,"access.mjs"));
mkdirSync(resolve(out,"audio"),{recursive:true});
for(const file of ["manifest.json",...Array.from({length:4},(_,i)=>"guide-"+i+".mp3")])
  copyFileSync(resolve("output/guides",file),resolve(out,"audio",file));
