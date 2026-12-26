# Obsidian Radio · 个人电台

把一篇笔记带到散步路上。挑好想听的文章，确认谁可以编辑和朗读，制作完成后在「节目库」里播放。下次用同一个浏览器打开，就能从上次停下的地方继续。

![从笔记或订阅选材，API 核对授权，Worker 制作音频，浏览器记录进度](README-assets/radio-flow.svg)

## 听听同一篇稿子的三种讲法

在基础版的「生成 → 声音导演」中，先选声音，再选讲法。**故事**让开场问句留一点余地，**简报**加快信息段，**夜读**把句尾放轻。保留「原声」就沿用原来的制作流程。推荐音色需要手动选用。

![基础版声音导演实际截图，故事预设下显示同稿的开场、展开和收尾节奏](README-assets/director.png)

点击试听只会为[固定短稿](packages/core/src/audition.ts)请求语音，可复用已生成的试听文件。已选笔记不会随试听发送。Edge 使用原生语速和力度，缺少 FFmpeg 时只保留读法与原生节奏。DeepSeek 将开场、正文和收尾分组合成，在本地调整速度、力度和停顿，可能增加请求次数和费用。长文会合并部分短段，实际停顿也受说话人影响。

**在 Windows 本地对听**　安装下方项目依赖，确认有 Microsoft Huihui Desktop、FFmpeg 和 ffprobe 后，在根目录运行 `node --import tsx scripts/director-demo.mjs`，打开终端打印的 `listen.html`。四版共用一篇原创短稿、同一离线音色及相同的响度处理，可分别比较问句后的停顿和最后一句的速度。此演示验证分段和音频处理，不能预测云端音色。生成的音频仅供本地审听。点「从第 17 秒听转折」，对比“不过，最受欢迎的那一期，只有雨声”前后的语速与留白。

故事模式每篇最多突出一次短转折。DeepSeek 将开场和结尾独立处理，转折相对常规正文分组最多再多一次请求。当转折出现在长批次中间，保留段落换行并提示节奏简化。正文按字数加权调速。复测失败或响度超出容差时，试听与节目摘要会提示人工核对。

## 换一副声音，听完《蓝椅子》

> 如果有一天，你收到了一张照片，背面写着，麻烦把声音寄回来，你会怎么办？

姐姐寄来了一张老照片。为了找回照片里的声音，讲述者带着录音机，回到了外婆住过的小巷。[这篇原创故事](scripts/listening/blue-chair.txt)有两种六分多钟的普通话演绎。

![离线盲听室，蓝椅子封面与随声音定位的原稿。点转折，两种声音都能跳到巷子安静下来的那一段。](README-assets/blue-chair.png)

先听开场，切换 A 和 B，再点「转折」听巷子突然静下来的那一刻。换声从当前段落开头重播。听到结尾再选一版，点「揭晓音色」查看实测响度和峰值。选票只留在当前页面。

<details>
<summary>在本机生成两版 MP3 和离线试听页</summary>

这是独立的试听工具，使用 [Kokoro 中文离线模型](https://k2-fsa.github.io/sherpa/onnx/tts/pretrained_models/kokoro.html) 和电台的故事节奏、音频处理流程。它只读上面的故事，不访问笔记、麦克风或语音服务。不会改动日常电台的默认音色。

准备 Node.js 24、Python 3.11、FFmpeg 和 ffprobe。下载 [Kokoro v1.1-zh INT8 模型包](https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/kokoro-int8-multi-lang-v1_1.tar.bz2)，把解压目录放在仓库旁边。下例使用 [103 种音色版本](https://k2-fsa.github.io/sherpa/onnx/tts/all/Chinese-English/kokoro-multi-lang-v1_1.html)中的 29 和 63。建议在独立的 Python 虚拟环境运行。

~~~sh
npm ci
python -m pip install numpy sherpa-onnx==2.0.4
node --import tsx scripts/listening/build.mjs ../kokoro-int8-multi-lang-v1_1
~~~

等待编码和音量复测结束，用浏览器打开 `output/blue-chair/index.html`。拷贝时保留同目录的两个 MP3。可在命令末尾追加新目录和进程数，例如 `output/second-listen 2`。已有目录不会被覆盖。本地模型、音频和选票不进仓库。

</details>

## 先试一篇

> 你听见过一座城市醒来的声音吗？

保存这篇原创短稿 [《城市醒来的声音》](README-assets/walk.markdown)。试着听三个地方。开场问句有没有给你时间想一想？「2026 年」和「RSS」好辨认吗？最后一句像不像朋友的邀请？

已有基础版时，打开 **生成 → 选择笔记文件**，选中 `walk.markdown`，点「核对与编辑」删改本次上传内容。原文件保持不变，离开页面后草稿不保留。请核对服务商。确认可以发送后点「加入生成队列」，再到「节目库」查看这期节目。多选文件时每篇单独生成一期。

**发送前请留意**　默认的 Edge TTS 会将播报稿发送到外部。关闭 AI 编辑依然需要语音合成。若只想验证代码，使用下面的离线测试，跳过生成和在线试听。

### 不接云服务，验证一次制作

在带有固定子模块的干净副本中，用 Node.js 24 和 npm 安装依赖。安装需要可用的软件包来源。安装完成后，这组检查不需要打开端口、部署容器、提供密钥或接入个人笔记库。

```sh
npm ci
npm ci --ignore-scripts --prefix tools/feedbridge
npm run test --workspace @obsidian-radio/api -- src/production.test.ts
node --import tsx --test tools/feedbridge/pair.test.mjs
node --test infra/p4/access/site.test.mjs infra/p4/access/expiry.test.mjs
```

[制作测试](apps/api/src/production.test.ts)把一篇虚构 RSS 短文写进内存数据库。服务商与授权不符时返回 `403`，确认后入队返回 `202`，重复入队返回 `409`。随后运行一次制作进程，检查交给合成器的稿件与最终节目状态。编辑和合成使用测试替身，这一步不会生成可听的 MP3。

### 在本机打开基础版

准备 Docker Compose。将 [.env.example](.env.example) 复制为根目录的 `.env`，设置独立的 `APP_PASSWORD` 和高强度随机 `SESSION_SECRET`。从仓库根目录执行以下命令。

```sh
docker compose --env-file .env -f infra/docker-compose.yml config --quiet
docker compose --env-file .env -f infra/docker-compose.yml up --build
```

浏览器打开 `http://127.0.0.1:8080`，使用刚设置的口令登录。默认仅监听回环地址，端口可通过 `WEB_PORT` 调整。[基础编排](infra/docker-compose.yml)使用独立数据卷，第一次体验只需上传示例文稿。

## 选材与授权

| 想听的内容 | 操作与边界 |
| --- | --- |
| 近期随笔 | 在「生成」导入 Markdown、TXT 或文件夹，逐篇勾选。批量导入前先移出私密内容。 |
| 笔记库里的长文 | 先看[只读挂载](infra/docker-compose.vault.yml)。仅授权需要的目录。自动选文优先有正文的 `#radio` 笔记，普通笔记至少 600 字。新文用尽时暂停，正文修改后可手动确认新版。 |
| 一期订阅 | 在「设置 → RSS 收件箱」添加公开 HTTPS 来源。合并后显示最近 25 篇。先看标记是摘要还是正文，电台不抓取原网页补全。 |
| 另一台设备选出的笔记 | [FeedBridge](tools/feedbridge) 可独立运行。带标记的 RSS 只供预览。签名投递需要采集端允许语音、电台授权该设备使用当前语音服务，并由用户确认制作。默认手动工具只允许预览。 |

**AI 节目编辑**　可在「设置」选择 DeepSeek、OpenAI 或 OpenCode Go，并分别授权目录、上传和 RSS。为 API 和 Worker 配置相同的 `RADIO_EDITOR_SECRET`，至少 32 字符。未设置时使用 `SESSION_SECRET`，也须满足长度要求。未开启、无授权或模型失败时回到原文朗读。测试模型连接会发送测试短句，可能计费。

## 排查一条节目

| 现象 | 先查哪里 |
| --- | --- |
| 没有可选文章 | [选文规则](packages/core/src/vault.ts)和[生成路由](apps/api/src/routes/generate.ts)决定哪些版本可用。空稿、已有节目和服务商授权不符的处理不同。 |
| 设备显示已送达，但还没有节目 | [收件接口](apps/api/src/routes/bridge.ts)只确认接收。核对设备权限、当前版本及是否已确认制作。投递回执丢失时，批处理桥会保留发件箱记录，后续执行发送时按退避时间重试。手动工作台应先核对收件箱，再重试原操作。 |
| 一直排队或合成失败 | [制作进程](apps/worker/src/worker.ts)与 API 应共享[数据库](packages/db/src/index.ts)和音频目录。检查 Worker、语音服务与 FFmpeg，避免反复提交同一篇。 |
| 换设备找不到续听位置 | [播放器](apps/web/src/components/audio-player.tsx)将[收听进度](apps/web/src/lib/player-storage.ts)保存在当前浏览器。换浏览器、换访问地址或清除站点数据都可能丢失进度。 |

## 家庭版与回退

[家庭版 P4](infra/p4/)使用单独的 HTTPS 入口。离线模式保留收听、收件和文件预览，关闭云端制作与外部刷新。需自备证书、运行状态和引导音频，按 [P4 配置模板](infra/p4/.env.example) 准备 `infra/p4/.env`。使用内网 IPv4 或回环地址，默认端口为 18080。电台与配套发送端的 `RADIO_BIND`、`RADIO_PORT` 应一致。

- **完整验证**　准备 FFmpeg、ffprobe，执行 `npm run build`、`npm run typecheck`、`npm test`。跨库合同测试会启动临时回环服务，详见[接手指南](HANDOFF.md)。
- **停止体验**　执行 `docker compose --env-file .env -f infra/docker-compose.yml stop` 保留基础版数据卷。
- **版本回退**　先备份 SQLite、音频、配置和设备状态，在隔离副本核对库结构与固定子模块。P4 的登录、Origin、证书与发送端需成套验证。已修改口令时，禁止直接退回旧认证实现。
