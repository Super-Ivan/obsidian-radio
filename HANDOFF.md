# Obsidian Radio 开发交接

先读 [README](README.md)。接手者应能区分素材进入、人工编辑、制作和播放。检查一条虚构素材何时获准进入下一步。

## 从哪里查

| 现象 | 首查位置 | 要确认的边界 |
| --- | --- | --- |
| 素材或授权不对 | [API](apps/api/src/app.ts)、[核心逻辑](packages/core/src/index.ts) | 设备证明、用户授权、重复投递和撤回 |
| 节目未生成 | [制作进程](apps/worker/src/worker.ts)、[数据层](packages/db/src/index.ts) | 入队、消费、失败重试及数据库版本 |
| 浏览器状态不对 | [前端](apps/web/src/app.tsx) | 页面操作与服务端状态是否一致 |
| 登录或来源失败 | [P4 入口](infra/p4/access/access.mjs) | 证书、来源、登录有效期和编排是否匹配 |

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
