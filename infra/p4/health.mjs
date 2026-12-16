import {readFileSync} from "node:fs";
if(process.argv[2]==="collector"){
 const status=JSON.parse(readFileSync("/state/last.json","utf8"));
 if(Date.now()-status.time>45000||status.failed)process.exit(1);
}else if(process.argv[2]==="edge"){
 const net=await import("node:net");
 const server=net.connect(18080,"127.0.0.1",()=>server.end());
 server.on("error",()=>process.exit(1));
}else{
 const res=await fetch("https://127.0.0.1:8443/health");
 if(!res.ok || (await res.json()).status!=="ok")process.exit(1);
}
