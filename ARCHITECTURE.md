# 比鲁开发指南

服务端使用 Node.js 24 及以上版本自带的 HTTP、SQLite 和子进程接口。前端使用浏览器原生 ES 模块。保留 `npm start`、`npm run admin -- grant <用户名>` 和原有环境变量，无需额外的打包或数据库服务。

## 从哪里开始改

| 需求 | 入口 |
| --- | --- |
| 进程启动、优雅重启和服务组合 | `server.js`、`backend/shutdown.js`、`backend/restart.js` |
| 静态资源、登录、权限和路由 | `backend/assets.js`、`accounts.js`、`router.js` |
| Codex 子进程、模型和事件 | `backend/rpc.js`、`model-catalog.js`、`events.js` |
| 开始任务、接收补充、停止、恢复连接 | `backend/chat.js`、`turns.js`、`streams.js` |
| 结构化问题和审批 | `backend/approvals.js`、`public/confirmation.js`、`public/questions.js` |
| 会话存取、重试和恢复 | `history-store.js`、`history-writer.js`、`backend/storage/` |
| 浏览器入口和选中会话 | `public/app.js`、`public/client/state.js`、`navigation.js` |
| 输入、引用、草稿、历史 | `public/client/composer.js`、`input-history.js`、`backend/storage/inputs.js` |
| 消息显示与流式播放 | `public/client/stream.js`、`playback.js`、`markdown.js`、`progress.js` |
| 未读提示、滚动和问题索引 | `public/client/notifications.js`、`viewport.js`、`public/question-index.js` |
| 主题和布局 | `public/style.css` 按原有层叠顺序导入 `public/styles/` 中的文件 |
| 技能库、权限、ZIP 与聊天选择器 | `backend/skills.js`、`skill-library.js`、`skill-files.js`、`public/client/skills.js`、`skill-picker.js` |
| 文件预览和版本比较 | `documents.js`、`public/library.js`、`public/review.js` |

## 工作台与比鲁

- `public/client/desk.js` 负责「任务、项目、技能、定时、记忆、概览」的页内切换。路径为 `/workspace?view=tasks`、`projects`、`skills`、`routines`、`memory`。概览沿用 `/workspace`。
- `backend/storage/tasks.js` 在终稿写事务内登记每轮的步骤名称、状态、产物引用和已读标志。历史正文按点击加载。通过 `GET /api/codex/runs?details=1` 获取运行摘要与未读，`GET /api/tasks` 分页，`POST /api/tasks/read` 按账号、会话、已看到的修订号确认。
- 项目和日程使用 `backend/storage/projects.js`、`backend/storage/routines.js` 新增的表。定时器只在监听成功后启动，先事务领取再调用共享聊天管线。每个数据目录只启动一个进程。
- 比鲁的动作来自 `public/bilu.svg`，由 `public/bilu.js` 根据交互、空闲计时和前后台任务切换。`public/client/theme.js` 管理场景，`weather.js` 与 `snowfall.js` 分别处理天气和雪花。

## 技能管理

| 接口 | 行为 |
| --- | --- |
| `GET /api/skills` | 按登录账号列出个人与公共技能，返回权限和异常目录提示 |
| `POST /api/skills` | 按 name、description、instructions 和 scope 生成 SKILL.md |
| `GET / PATCH / DELETE /api/skills/:id` | 查看、修改描述和正文、切换 enabled 或删除 |
| `POST /api/skills/import?scope=personal`、`GET /api/skills/:id/export` | 传输原始 ZIP 数据 |
| `POST /api/skills/:id/publish` | 管理员将自己的个人技能发布为公共技能 |
| `POST /api/skills/draft` | 以 prompt 或所属账号的 conversationId 生成草稿，用户明确保存后才写入磁盘 |

技能正文和资源以文件为准，管理员角色沿用原有授权。只接受作用域和名称构成的 ID，路径由服务端推导。技能变更串行执行，导入时先校验全部条目，再在扫描目录外暂存并移动。避免与其他实例并发管理同一组目录。AI 草稿复用独立的临时线程，用量单独写入 `skill_usage`，不增加会话数。

`POST /api/codex` 接受可选的 `skillId`。点选后服务端按实际 cwd 强制刷新 `skills/list`，匹配启用状态、名称和文件路径，再向 `turn/start` 同时传递文字提及和原生 skill 输入。历史只记录用户原话与 `skillName`。自动选择使用按 cwd 缓存的原生技能目录，写入、`skills/changed` 或断线后清空缓存。新建和恢复线程使用一致的账号目录。不要用共享进程的全局技能开关实现个人停用。

## 消息生命周期

1. 浏览器提交一次 POST。服务端按 Web 账号和会话 ID 建立运行记录，并校验会话版本。保存问题和空回复后开启 SSE。
2. 服务端启动或恢复对应的 Codex 线程。子进程继承服务的环境变量。模型选择、自动摘要和澄清偏好沿用原来的设置。
3. Codex 返回的事件按线程分流。浏览器只跟随当前视图，切换会话不取消后台工作。断流后只重试读取已有任务，最多三次，不重发原问题。任务已经完成时重新读取已保存的回答。
4. 播放中的 Markdown 只更新尚未稳定的尾部。终稿统一解析一次，处理跨段引用。工具执行、确认卡和正文的显示逻辑相互独立。
5. 正常结束后通过写队列提交终稿和用量。写锁冲突或失败时，原有的待保存文件仍用于恢复。子进程异常退出后，当前任务会中断，下一次 RPC 按需重新初始化。命令和审批不会自动重放。

## 优雅重启

- macOS 和 Linux 上在项目目录执行 `npm run restart`。本机控制命令通过仅服务账号可访问的 Unix Socket 通知当前实例，等启动标识变化且 HTTP 恢复监听后退出。也可向 Node 主进程发 `SIGHUP`。首次安装此功能时须在旧服务空闲后手动停启一次。
- `SIGTERM` 和 `SIGINT` 等待收尾后退出，由外部管理器决定是否重新拉起。停机优先于重启。进程管理器要先只给 Node 发信号，强杀宽限时间要大于等待上限和额外 15 秒收尾时间之和。
- 默认等待上限为 10 分钟，启动服务时通过 `BILU_SHUTDOWN_TIMEOUT_MS` 设置毫秒数。开始等待后暂停领取定时任务，拒绝新会话轮次、笑话和 AI 技能草稿，返回 HTTP 503。进度、SSE 重连、补充要求、停止和审批接口继续工作。`/api/codex/runs?details=1` 的 `draining` 和 `drainDeadline` 用于提示用户，截止时刻为 Unix 毫秒。
- 生命周期按请求处理和后台作业的 Promise 跟踪，覆盖断开浏览器的对话、定时结果写回、标题和归档。新增长时间后台工作时需要交给 `track`。全部完成后立即释放监听端口、关闭 Codex 和数据库，并在重启模式下重新载入代码。超过上限后尝试保存部分内容，最多再等待 15 秒。强杀和崩溃无法保证最后进度落盘。
- 控制目录 `.data/run/` 只存放运行时套接字，备份时排除。重启沿用现有进程环境，更新环境变量需重新启动进程。

## 数据和兼容性

`conversations.messages` 继续保留完整会话。生成期间约每 350 ms 合并一次变动，只向新增的 `reply_checkpoints` 表写入当前一轮的补充消息、回复和用量。用量视图将尚未提交的增量与历史统计合并。最终事务写回完整会话并删除对应临时记录，防止重复计数。

重启时先恢复 `.data/pending-replies` 中的终稿，再把版本仍匹配的进度记录合并为已中断回复。尚未写入数据库或待保存文件的数据可能丢失。每个数据目录只运行一个服务进程。升级或回退前先等运行中任务结束，停止服务并备份整个 `.data` 和公共技能所在的 `.agents` 目录。旧版本无法读取新表中的未完成进度。

输入历史仅复用已发送的文字。当前对话直接读页面已有消息，账号范围按需查询最近活跃的 50 条未归档会话，最多取 50 条输入。跳过继承的分支副本和自动指令，不把原附件、引用或工具详情放进新问题。

## 验证

- `npm test` 运行单元测试和 HTTP 集成测试。集成测试需要本机回环端口，使用临时目录、模拟 CLI 和独立账号。
- `npm run test:browser` 使用 Chrome 无头模式和临时用户目录。可通过 `CHROME_BIN` 指定可执行文件。测试使用的 Word 文档为合成样例。
- `npm run benchmark` 在临时 SQLite 库中对比整段写入和生成期间的进度保存。每组预热 5 次、取样 30 次，结果只反映本机写入开销。

测试服务的 PATH 仅包含临时目录下的 Node 和模拟 CLI。测试不依赖实际登录凭据。部署时保留整个项目目录结构，包括 `backend/`、`public/client/`、`public/styles/`。
