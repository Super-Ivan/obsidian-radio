import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./build.mjs", import.meta.url));

async function fixture(root) {
  // The actual builder runs against this tiny source tree, never the developer's dist or audio.
  const files = {
    "infra/p4/install.ts": 'export const sample = "install";',
    "apps/api/src/app.ts": 'export const sample = "radio";',
    "tools/feedbridge/bridge.mjs": 'export const sample = "collector";',
    "tools/feedbridge/delivery.schema.json": "{}",
    "apps/web/dist/index.html": '<html lang="zh-CN">电台样例</html>',
    "apps/web/dist/静态 文件/入口.js": "export default '中文正文';",
    "tools/feedbridge/nas/index.html": "发送端",
    "tools/feedbridge/nas/ui.js": "void 0;",
    "infra/p4/access/access.mjs": "export {};",
    "infra/p4/guides.json": "[]",
    "output/guides/manifest.json": "{}"
  };
  for (const name of ["audio-check", "serve", "gateway", "scan", "verify", "health", "publish"]) {
    files["infra/p4/" + name + ".mjs"] = "export {};";
  }
  for (let i = 0; i < 4; i++) files["output/guides/guide-" + i + ".mp3"] = Buffer.from([0, i, 255]);
  for (const [name, value] of Object.entries(files)) {
    const path = join(root, name);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, value);
  }
  return files;
}

for (const absolute of [true, false]) {
  test("P4 builds in a Chinese workspace with " + (absolute ? "absolute" : "relative") + " output", async t => {
    const parent = await realpath(tmpdir());
    const temp = await mkdtemp(join(parent, "radio-p4-"));
    t.after(async () => {
      assert.equal(dirname(temp), parent);
      assert.ok(basename(temp).startsWith("radio-p4-"));
      assert.equal(await realpath(temp), temp);
      await rm(temp, { recursive: true });
    });

    const workspace = "agent项目仓库";
    const cwd = join(temp, workspace, "构建 样例");
    const files = await fixture(cwd);
    const relative = join("output", "离线 预览");
    const out = resolve(cwd, relative);
    const run = spawnSync(process.execPath, [script, absolute ? out : relative], {
      cwd, windowsHide: true, encoding: "utf8", timeout: 30000
    });
    assert.ifError(run.error);
    assert.equal(run.status, 0, "build exit " + run.status + ": " + run.stderr);
    assert.deepEqual(await readdir(temp), [workspace]);
    assert.deepEqual(await readdir(join(temp, workspace)), ["构建 样例"]);
    assert.deepEqual((await readdir(join(cwd, "output"))).sort(), ["guides", "离线 预览"].sort());
    assert.deepEqual((await readdir(join(out, "web"))).sort(), ["index.html", "静态 文件"].sort());
    assert.equal(await readFile(join(out, "web/静态 文件/入口.js"), "utf8"), files["apps/web/dist/静态 文件/入口.js"]);
    assert.equal(await readFile(join(out, "web/index.html"), "utf8"), '<html lang="zh-CN" data-radio="offline">电台样例</html>');
    assert.equal(await readFile(join(cwd, "apps/web/dist/index.html"), "utf8"), files["apps/web/dist/index.html"]);
    assert.equal(await readFile(join(out, "sender-index.html"), "utf8"), "发送端");
    assert.deepEqual(await readFile(join(out, "audio/guide-3.mp3")), files["output/guides/guide-3.mp3"]);
    for (const name of ["install", "radio", "collector"]) {
      assert.match(await readFile(join(out, name + ".mjs"), "utf8"), new RegExp('"' + name + '"'));
    }
  });
}
