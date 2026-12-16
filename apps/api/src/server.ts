import { pathToFileURL } from "node:url";

import { buildApp } from "./app";

export const startServer = async () => {
  const app = await buildApp();
  const host = process.env.HOST ?? "0.0.0.0";
  const port = Number(process.env.PORT ?? "3001");

  await app.listen({ host, port });
  return app;
};

const entrypoint = process.argv[1];

if (entrypoint && import.meta.url === pathToFileURL(entrypoint).href) {
  await startServer();
}
