# Obsidian Radio 开发交接

先读 [README](README.md)。接手者应能区分素材进入、人工编辑、制作和播放。检查一条虚构素材何时获准进入下一步。

## 从哪里查

| 现象 | 首查位置 | 要确认的边界 |
| --- | --- | --- |
| 素材或授权不对 | [API](apps/api/src/app.ts)、[核心逻辑](packages/core/src/index.ts) | 设备证明、用户授权、重复投递和撤回 |
| 节目未生成 | [制作进程](apps/worker/src/worker.ts)、[数据层](packages/db/src/index.ts) | 入队、消费、失败重试及数据库版本 |
| 浏览器状态不对 | [前端](apps/web/src/app.tsx) | 页面操作与服务端状态是否一致 |
| 登录或来源失败 | [P4 入口](infra/p4/access/access.mjs) | 证书、来源、登录有效期和编排是否匹配 |

## 声音导演和续听

- 基础版「生成」由 [声音导演](apps/web/src/components/voice-director.tsx)选择预设。POST /generate 可选 direction 为 story、brief、calm，省略时兼容原流程。每篇独立任务携带预设，[生成路由](apps/api/src/routes/generate.ts)继续校验授权。上传草稿仅在浏览器内编辑，提交时发送修改后的内容。确认目录新版不会上传本地草稿。
- POST /media/voice-preview 沿用旧版试听，导演试听另传 sample 为 director、voiceId、consent 和可选 direction。只使用内置短稿。缓存按版本、服务商、音色、预设及降级状态区分。换稿或改节奏策略时更新缓存版本。API 与 Worker 需同时升级，均需匹配 Python 合成脚本和 FFmpeg。
- [节奏规划](packages/core/src/direction.ts)只处理送入语音合成的文本，保留节目原稿。Edge 逐段请求，DeepSeek 使用[受限分组](apps/worker/src/tts/directed-batches.ts)。已支持的读法限常见缩写、年份和部分百分数，生僻专名建议先在本次上传中手动核对。恢复原声时不传 direction。没有数据库迁移，若回退先处理在途任务。播放器新增可选连播偏好，旧版可忽略。
- 依赖就绪后运行 `npm run build`、`npm run typecheck`、`npm test`、`python -B apps/worker/scripts/edge_tts_synthesize_test.py`。用装有 Chrome 和 Python Playwright 的环境运行 `python -B scripts/director-screen.py`，浏览器拦截请求并使用虚构响应，覆盖上传编辑、试听失败和入队，也验证试听与节目双向暂停、续播进度。将 `.local/director-v2/screen-1100.png` 与 [README 截图](README-assets/director.png) 对照。Windows 离线样片见 README。不要把本机生成物、凭据、私人笔记加入版本库。

### 第二轮验收要点

- [读音规则](packages/core/src/pronunciation.ts)在不能确定含义时保留原文，例如带符号、千位分组、版本号和非标准日期。脚本内主动纠正与供应商最终发音需分开核对。
- [音色解析](packages/core/src/voice.ts)供 API 与定时任务共用。切换到 Edge 后，旧 tide 或 stella 回退到当前配置的中文音色或云扬，保留原设置。合成入口还有一次服务商适配。
- 编码前检查普通和导演路径的 WAV 结构、单声道 PCM16、采样率和长度。无头 PCM 按 24 kHz 单声道 PCM16 解释，无法凭字节识别所有偶数长度截断。复测警告随试听缓存的 .notice 文件一起保留，更新或清理缓存时需同步处理。导演试听缓存为 v3，普通设置试听仍使用原缓存。原声导演试听与正式节目共用原声分段和重音规则。
- 同稿样片在本机 .local/director-v2。Windows 离线音色和真实 FFmpeg 使用导演计划，云端请求用替身，无法证明真实音色和听感。测试入口包括 [设备切换回归](apps/api/src/voice-switch.test.ts)、[导演试听](apps/api/src/director.test.ts)和[分段验证](apps/worker/src/tts/direction.test.ts)。回退需将 API、Worker、共用规则和 Web 同步还原，保留现有数据与子模块版本。

### 长稿与同段盲听

- [盲听生成器](scripts/listening/build.mjs)只处理固定故事，使用独立 Python 进程生成本地 PCM。随后调用 Worker 的后处理器逐段变速、裁切静音、插入停顿，记录采样点换算出的起始毫秒。转成 44.1 kHz 后再做一次短时限幅，减少 MP3 过峰。以 MP3 复测结果为准。
- 先按 README 在默认目录生成一对完整样片。用有 Chrome 与 Python Playwright 的环境运行 `python -B scripts/listening/check.py`。核对两版都超过五分钟、每版响度在 −16±0.5 LUFS 内、两版差值不超过 0.5 LU、峰值不超过 −1.5 dBTP。检查自动跟读、换声定位、快速切换、缺文件重试和揭晓结果。
- 听完整稿时记录错字、多音字、重音与接缝。模型输出有口音与停连差异，离线对听结果不能用来代替正式服务的验收。该工具不写服务配置、数据库或网页播放器偏好。只撤下试听包时不必更改服务。回退合成代码时一起还原导演缓存键、播放器、脚本和共享规则。

## 先跑这组检查

用 Node.js 24。在根目录先执行不需要外部服务的入口回归。

~~~sh
node --test infra/p4/access/site.test.mjs infra/p4/access/expiry.test.mjs
git ls-tree HEAD tools/feedbridge
git submodule status -- tools/feedbridge
~~~

正常子模块行首为空格。若未初始化，在干净克隆中执行 `git submodule update --init --recursive`。出现版本偏移或冲突时先确认归属，保留现场。按 [README](README.md) 安装两处依赖并构建，随后运行下面的合同测试。

~~~sh
node --import tsx --test tools/feedbridge/contract.test.mjs tools/feedbridge/pair.test.mjs
~~~

## 中文路径回归

根目录执行 `npm ci` 后，运行 `npm run test:p4`。它覆盖入口检查及[构建路径测试](infra/p4/build.test.mjs)，也已纳入 `npm test`。构建测试在临时中文目录内创建虚构网页、脚本和音频占位文件，分别用绝对路径和相对路径调用实际构建脚本，不需要家庭配置或运行中的服务。

Windows 上改动 Web 资源复制时保留 `await cp(...)`，核对中文父目录、文件名和内容，不能仅凭进程退出码判断复制成功。

## 审查与回退

- FeedBridge 在自己的仓库开发。先验证桥候选版本，再决定是否更新本库的固定提交。记录两边的提交号和联合测试结果。
- 入口测试不证明节目可以生成。涉及制作时另查 ffmpeg、ffprobe、虚构样本和临时库。禁止把真实笔记交给外部语音或模型服务做测试。
- 回退前核对程序与库结构的兼容性。涉及入口时一起核对编排、证书和路由。重建测试副本时按原提交取回子模块，保留现有数据卷。

## 换人或换对话

在大版本、跨模块变更或任务中断前更新交接。接手者先读本页与 [README](README.md)，再检查当前工作区。

~~~sh
git status -sb
git log -3 --oneline
git worktree list
~~~

确认仓库、分支和并行任务后再写代码。为并行任务使用独立工作树和分支，记录负责人和改动范围。只提交自己的差异。合并前复核接口、数据处理和测试结果，保留可回退的版本。未经授权不发布或变更运行服务。

在团队认可的私有记录中写清以下六项。不要把账号、密钥、原始资料或机器路径贴进仓库。

| 项目 | 要回答的问题 |
| --- | --- |
| 任务 | 谁负责，目标是什么，什么结果算完成？ |
| 版本 | 基准提交、未提交差异、远端及部署分别是什么状态？ |
| 决策 | 哪个接口或数据约定变了，为什么，影响哪些使用者？ |
| 验证 | 在什么环境跑了哪些命令，结果如何，哪些没测？ |
| 风险 | 仍有什么已知问题，何时停止，怎样回退代码及数据？ |
| 下一步 | 从哪个文件开始，如何复现，成功标准是什么？ |

**交接通过条件**　换一个干净副本，接手者无需旧聊天即可定位入口、完成最小验证、说清剩余风险和下一步。缺少的步骤先补文档。原对话保留作历史依据。
