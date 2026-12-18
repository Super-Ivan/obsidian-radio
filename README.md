# Obsidian Radio · 个人电台

[开发交接与最小验证](HANDOFF.md)

把来不及读的文章编成一档中文节目。先在浏览器里从 Markdown 笔记、RSS 和收件箱挑选素材，再编排、生成播报稿，最后到节目库播放和续听。

**React + Vite**　·　**Fastify + SQLite**　·　**Node.js + Python**

| 想做什么 | 从这里看 |
| --- | --- |
| 挑文章、调顺序、听节目 | [Web 播放器与工作台](apps/web/src/) |
| 接订阅、管理授权和节目 | [API](apps/api/src/) · [数据库](packages/db/src/) |
| 研究脚本处理和语音合成 | [制作队列](apps/worker/src/) · [公共模型](packages/core/src/) |
| 只让指定笔记进入收件箱 | [FeedBridge](https://github.com/Super-Ivan/feedbridge) 作为子模块固定在 `tools/feedbridge`，也能独立运行 |

## 先验证本地链路

使用 Node.js 24 和 npm。完整测试需要 ffmpeg 和 ffprobe。测试使用虚构内容，无需提供笔记库或云端密钥。

```sh
git clone --recurse-submodules https://github.com/Super-Ivan/obsidian-radio.git
cd obsidian-radio
npm ci
npm ci --ignore-scripts --prefix tools/feedbridge
npm run build
node --import tsx --test tools/feedbridge/contract.test.mjs tools/feedbridge/pair.test.mjs
```

## 启动基础版

复制 [.env.example](.env.example) 为 `.env`，填写独立的 `APP_PASSWORD` 和高强度随机 `SESSION_SECRET`。安装 Docker Compose 后运行：

```sh
docker compose --env-file .env -f infra/docker-compose.yml up --build
```

浏览器访问 [本机 8080](http://127.0.0.1:8080)。基础编排使用独立数据卷。导入真实笔记前，先阅读[只读挂载配置](infra/docker-compose.vault.yml)并限制可选目录。

**隐私边界**　语音合成和外部模型可能把文本发送给提供商。先检查设置、费用与内容授权。`infra/p4` 保留家庭版扩展源码，依赖自备证书、运行配置和引导音频，基础编排不包含这些材料。

## P4 家庭入口

P4 编排与基础版单独配置。按 [模板](infra/p4/.env.example) 准备 infra/p4/.env。先用 docker compose --env-file infra/p4/.env -f infra/p4/compose.yaml config --quiet 核对。RADIO_BIND 只允许内网 IPv4 或 127.0.0.1，RADIO_PORT 默认为 18080。P4 的 HTTPS Origin 由这两个值确定，登录与 /sender/ 共用。FeedBridge P4 的两项配置必须相同。

不要只替换 serve.mjs。更新时应同时验证 access.mjs、编排、证书和配套发送工具，保留原数据卷与身份文件。P4_LOCAL_ROOT 仅用于隔离测试。离线回归运行 node --test infra/p4/access/*.test.mjs。
