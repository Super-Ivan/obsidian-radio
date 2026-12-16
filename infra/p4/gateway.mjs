import net from "node:net";
net.createServer(client=>{
  if(!/^192\.168\.0\.\d+$/.test(client.remoteAddress||""))return client.destroy();
  const radio=net.connect(8443,"radio");
  const stop=()=>{client.destroy();radio.destroy()};
  for(const s of [client,radio]){s.on("error",stop);s.on("close",stop);s.setTimeout(60000,stop);}
  client.pipe(radio).pipe(client);
}).listen(18080,"0.0.0.0");
