# 比鲁开发指南

服务端使用 Node.js 24 及以上版本自带的 HTTP、SQLite 和子进程接口。前端使用浏览器原生 ES 模块。保留 `npm start`、`npm run admin -- grant <用户名>` 和原有环境变量，无需额外的打包或数据库服务。

## 从哪里开始改

| 需求 | 入口 |
| --- | --- |
| 进程启动、停止和服务组合 | `server.js` |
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
| 文件预览和版本比较 | `documents.js`、`public/library.js`、`public/review.js` |

## 工作台与比鲁

- `public/client/desk.js` 负责「任务、项目、定时、记忆、概览」的页内切换。路径为 `/workspace?view=tasks`、`projects`、`routines`、`memory`。概览沿用 `/workspace`。
- `backend/storage/tasks.js` 在终稿写事务内登记每轮的步骤名称、状态、产物引用和已读标志。历史正文按点击加载。通过 `GET /api/codex/runs?details=1` 获取运行摘要与未读，`GET /api/tasks` 分页，`POST /api/tasks/read` 按账号、会话、已看到的修订号确认。
- 项目和日程使用 `backend/storage/projects.js`、`backend/storage/routines.js` 新增的表。定时器只在监听成功后启动，先事务领取再调用共享聊天管线。每个数据目录只启动一个进程。
- 比鲁的动作来自 `public/bilu.svg`，由 `public/bilu.js` 根据交互、空闲计时和前后台任务切换。`public/client/theme.js` 管理场景，`weather.js` 与 `snowfall.js` 分别处理天气和雪花。

## 消息生命周期

1. 浏览器提交一次 POST。服务端按 Web 账号和会话 ID 建立运行记录，并校验会话版本。保存问题和空回复后开启 SSE。
2. 服务端启动或恢复对应的 Codex 线程。子进程继承服务的环境变量。模型选择、自动摘要和澄清偏好沿用原来的设置。
3. Codex 返回的事件按线程分流。浏览器只跟随当前视图，切换会话不取消后台工作。断流后只重试读取已有任务，最多三次，不重发原问题。任务已经完成时重新读取已保存的回答。
4. 播放中的 Markdown 只更新尚未稳定的尾部。终稿统一解析一次，处理跨段引用。工具执行、确认卡和正文的显示逻辑相互独立。
5. 正常结束后通过写队列提交终稿和用量。写锁冲突或失败时，原有的待保存文件仍用于恢复。子进程异常退出后，当前任务会中断，下一次 RPC 按需重新初始化。命令和审批不会自动重放。

## 数据和兼容性

`conversations.messages` 继续保留完整会话。生成期间约每 350 ms 合并一次变动，只向新增的 `reply_checkpoints` 表写入当前一轮的补充消息、回复和用量。用量视图将尚未提交的增量与历史统计合并。最终事务写回完整会话并删除对应临时记录，防止重复计数。

重启时先恢复 `.data/pending-replies` 中的终稿，再把版本仍匹配的进度记录合并为已中断回复。尚未写入数据库或待保存文件的数据可能丢失。每个数据目录只运行一个服务进程。升级或回退前先等运行中任务结束，停止服务并备份整个 `.data` 目录。旧版本无法读取新表中的未完成进度。

输入历史仅复用已发送的文字。当前对话直接读页面已有消息，账号范围按需查询最近活跃的 50 条未归档会话，最多取 50 条输入。跳过继承的分支副本和自动指令，不把原附件、引用或工具详情放进新问题。

## 验证

- `npm test` 运行单元测试和 HTTP 集成测试。集成测试需要本机回环端口，使用临时目录、模拟 CLI 和独立账号。
- `npm run test:browser` 使用 Chrome 无头模式和临时用户目录。可通过 `CHROME_BIN` 指定可执行文件。测试使用的 Word 文档为合成样例。
- `npm run benchmark` 在临时 SQLite 库中对比整段写入和生成期间的进度保存。每组预热 5 次、取样 30 次，结果只反映本机写入开销。

测试服务的 PATH 仅包含临时目录下的 Node 和模拟 CLI。测试不依赖实际登录凭据。部署时保留整个项目目录结构，包括 `backend/`、`public/client/`、`public/styles/`。
