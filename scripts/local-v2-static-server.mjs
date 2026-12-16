import { createReadStream, existsSync } from "node:fs";
import { extname, join, normalize, resolve, sep } from "node:path";
import { createServer, request as requestHttp } from "node:http";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const distRoot = join(root, "apps", "web", "dist");
const apiOrigin = process.env.LOCAL_V2_API_ORIGIN ?? "http://127.0.0.1:3001";
const host = process.env.LOCAL_V2_HOST ?? "127.0.0.1";
const port = Number(process.env.LOCAL_V2_PORT ?? "5173");

const proxyPrefixes = ["/auth", "/generate", "/media", "/programs", "/settings", "/uploads", "/v2"];
const contentTypes = new Map([
  [".css", "text/css; charset=utf-8"],
  [".html", "text/html; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".map", "application/json; charset=utf-8"],
  [".svg", "image/svg+xml"]
]);

const isProxyRequest = (pathname) =>
  proxyPrefixes.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));

const sendStaticFile = (response, filePath) => {
  const extension = extname(filePath);
  response.writeHead(200, {
    "Content-Type": contentTypes.get(extension) ?? "application/octet-stream"
  });
  createReadStream(filePath).pipe(response);
};

const resolveStaticPath = (pathname) => {
  const decodedPath = decodeURIComponent(pathname);
  const normalizedPath = normalize(decodedPath).replace(/^(\.\.[/\\])+/, "");
  const relativePath = normalizedPath === sep ? "index.html" : normalizedPath.replace(/^[/\\]/, "");
  const filePath = join(distRoot, relativePath);

  if (!filePath.startsWith(distRoot)) {
    return join(distRoot, "index.html");
  }

  return existsSync(filePath) ? filePath : join(distRoot, "index.html");
};

const proxyRequest = (clientRequest, clientResponse, targetUrl) => {
  const proxy = requestHttp(
    targetUrl,
    {
      method: clientRequest.method,
      headers: {
        ...clientRequest.headers,
        host: targetUrl.host
      }
    },
    (proxyResponse) => {
      clientResponse.writeHead(proxyResponse.statusCode ?? 502, proxyResponse.headers);
      proxyResponse.pipe(clientResponse);
    }
  );

  proxy.on("error", (error) => {
    clientResponse.writeHead(502, { "Content-Type": "application/json; charset=utf-8" });
    clientResponse.end(JSON.stringify({ message: error.message }));
  });

  clientRequest.pipe(proxy);
};

createServer((request, response) => {
  const requestUrl = new URL(request.url ?? "/", `http://${request.headers.host ?? `${host}:${port}`}`);

  if (isProxyRequest(requestUrl.pathname)) {
    proxyRequest(request, response, new URL(`${requestUrl.pathname}${requestUrl.search}`, apiOrigin));
    return;
  }

  sendStaticFile(response, resolveStaticPath(requestUrl.pathname));
}).listen(port, host, () => {
  console.log(`Local v2 web server listening at http://${host}:${port}`);
});
