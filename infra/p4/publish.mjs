import {readFileSync,writeFileSync,renameSync,chmodSync,readdirSync} from "node:fs";
import {openBridge} from "./collector.mjs";
process.umask(0o077);
const guides=JSON.parse(readFileSync(new URL("./guides.json",import.meta.url)));
const target="/samples/Guides";
for(const [file,title,...body] of guides) {
  const text=["---","tags: [radio]","---","# "+title,"",body.join("\n\n")].join("\n");
  if(process.argv.includes("--init"))writeFileSync(target+"/"+file,text,{flag:"wx"});
  if(readFileSync(target+"/"+file,"utf8")!==text)throw Error("Demo guide mismatch");
}
if(readdirSync(target).length!==guides.length)throw Error("Demo directory changed");
const b=openBridge("/state/public");
try{
  if(b.scan({root:"/samples",folders:["Guides"]})!==guides.length)throw Error("Unexpected sample count");
  const xml=b.feeds("https://example.org/radio-guides")["rss.xml"];
  if(!guides.every(([,title,...body])=>xml.includes(title)&&body.every(p=>xml.includes(p))))throw Error("Incomplete RSS");
  writeFileSync("/export/rss.xml.tmp",xml);
  chmodSync("/export/rss.xml.tmp",0o644);
  renameSync("/export/rss.xml.tmp","/export/rss.xml");
  console.log("Published",guides.length,"verified sample guides");
}finally{b.close();}
