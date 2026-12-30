# 比鲁

A local Codex workspace with streamed activity, collapsible steps, and real approval cards.

[重构后的模块说明、存储兼容性和测试方法](ARCHITECTURE.md)

## Run

Requires Node.js 24+ and the Codex CLI installed and authenticated on the same machine.

    npm ci
    npm start

Open http://127.0.0.1:4173/. Node serves the page, assets, APIs, uploads, and live responses on one listener. Codex app-server communicates with Node over standard input and output. It needs no separate inbound port.

For a container or a LAN deployment, set `BIND_HOST=0.0.0.0` and set `APP_ORIGIN` to the exact browser-facing origin, including the scheme and a non-default port, for example `http://192.168.1.10:4173`. Publish TCP 4173 for the app. `PORT` overrides the default port when needed. Load these settings into the process environment before running `npm start`.

## Graceful restart

From the running checkout on macOS or Linux, use a second terminal as the same OS user:

    npm run restart

The command asks the local server to drain and waits for the replacement to listen. Existing chats, scheduled runs, approvals, reconnections, progress updates, follow-ups and stop requests remain available. The scheduler stops taking new jobs. New chat turns, jokes and AI skill drafts receive HTTP 503. The browser preserves the draft for manual submission after restart.

The default wait is **10 minutes**. Set `BILU_SHUTDOWN_TIMEOUT_MS` in the server environment before startup to change it (e.g. `14400000` for four hours). When work finishes early, restart begins immediately. At the deadline the service interrupts unfinished work and allows up to 15 more seconds for cleanup. Pending writes and progress snapshots can be recovered on startup. Interrupted turns do not automatically resume.

- `SIGHUP` on the Node server requests the same restart. It re-executes Node with its existing PID, arguments and environment using `process.execve`. The replacement loads the code on disk. Expect a short gap in HTTP service. Use a supervisor stop/start for environment or runtime changes.
- `SIGTERM` and `SIGINT` (Ctrl+C) drain and exit. A stop overrides a pending restart. Repeated signals do not reset the deadline. When using a supervisor, send the initial stop to the Node process only and allow longer than the grace period plus cleanup before a forced kill. A container-wide kill, machine shutdown or process crash can cut the wait short.
- The control socket is local to the service account in `.data/run/` (mode 0700). Exclude this runtime directory from backups. There is no HTTP restart endpoint. To upgrade a process predating this feature, wait until it is idle, stop it and run `npm start` once with the updated code. Do not run a second instance over the same data directory.

## Home and navigation

**首页** starts a fresh draft. The cards prioritize pending work, recent conversations and the latest file. Cards marked **灵感** insert editable suggestions and never send a message. **对话** opens the full-window chat directly. A home draft opens in a new chat. Otherwise the last visited or most recent available conversation resumes. Use the sidebar button for history, **文件** for the library, and the profile initial for **我的空间**. The sun or moon switches the scene. The plain mint theme remains available in preferences.

**文件** opens `/workspace?view=files`. Desktop previews share the window with the conversation or file list. Narrow layouts switch between views. For uploaded Markdown and plain text, the pencil edits an in-memory copy. Download the copy before reloading or logging out. The original file remains unchanged.

**我的空间** also fills the window. Select **圣诞夜** at the lower left of the home page or choose **圣诞 · 雪夜** in preferences. The theme and the animation pause setting are saved in this browser. Snow and lighting effects run only on the visible home page and respect the system's reduced motion setting.

## Companion, tasks and projects

Choose the scene and weather at the bottom of the home page. **跟随时间** uses your browser clock, changing at 05:00, 08:00, 17:00 and 19:00. Clear, rain and snow are visual effects. They do not request your location. The original illustrations remain under **海风原画**. Move your pointer near Bilu or stroke the top of its head. On a clear coast, tap the sea to look for the whale. Use the pause button or your operating system's reduced motion setting to limit animation.

In the animated coastal scenes, tap or drag the fish, feather wand or yarn ball, or tap a paw for a high five. Leave the home page visible with an empty draft for about eight seconds and Bilu will start playing on its own. Typing, attaching a file, leaving the page or pausing motion interrupts play. These interactions run locally without a model call.

**任务** opens the task center. View active turns, elapsed time, tool steps, requests for confirmation and completed results. Select a task to open its conversation. Each new finished turn records its own deliverables with independent file IDs. **有产物** filters to those turns. The file library retains previous uploads and generated files. Older conversations are not scanned to populate the task center during installation. Archived conversations are hidden from tasks until restored.

Unread replies are scoped to the web account. Viewing a reply acknowledges up to the loaded revision. An older browser cannot acknowledge newer work. When the web page is running, the task list checks for updates about every 2.5 seconds while busy and every 15 seconds when idle. Completed replies show a four-second in-page notice without moving focus or interrupting typing. Both the in-page notice and optional desktop alerts display the conversation title and a preview of the first sentence (up to 72 characters). Desktop previews may be visible on the lock screen. When the tab is hidden, enable **任务 → 开启桌面通知** for optional browser notifications. They require permission and an open page, and the page requests dismissal after five seconds. Without permission, the latest unread result is announced when you return.

In **我的空间**, **项目** groups conversations and files. A conversation or file belongs to at most one project. New output is grouped with the conversation's current project. Project instructions are supplied on subsequent turns, while file contents are only sent when explicitly attached. Removing a project preserves its conversations and files. **记忆** stores only preferences the user enters. Enabled entries accompany future chat turns and scheduled prompts. Disabling or deleting a preference does not erase previous model context. Keep credentials and sensitive information out of these fields.

**定时** supports one-off, daily and weekly schedules. New schedules start paused unless the user opts into model usage. Each execution opens its own conversation under the plan owner's account using the default model, normal limits and existing approval process. The Node service must remain running. Recurring schedules use the server's local clock. After downtime only one missed occurrence per plan is run, with no automatic replay of ambiguous interrupted calls. Pausing or removing a plan does not cancel a turn already started.

## Skills

Open **我的空间 → 技能** at `/workspace?view=skills`. Create a skill with a lowercase hyphenated name, a description of when to use it, and Markdown instructions. Search by name or description. **使用** starts a fresh chat with the skill selected. In an existing chat, click **技能** or type `$` and choose a result with the arrow keys and Enter. The chip applies to one message. Removing it leaves the draft intact.

- **AI 创建** and **从对话创建技能** generate an editable preview. They call the default model and count against account limits. The optional conversation input includes up to 12 messages of up to 1,500 characters each, without separate attachments or tool traces. Check for private details before saving or publishing.
- Everyone can manage their personal skills. Only administrators can create, edit, enable, disable or remove public skills. **发布为公共** moves an administrator’s own skill and its resources to the public library and enables it for all accounts. No account can browse another account's private library through this API.
- Import a trusted ZIP of up to 10 MiB containing one `SKILL.md`, either at the root or inside one enclosing directory. The expanded package may contain up to 64 files and 9 MiB. Reference documents, images and templates are supported at the root or in `references`, `assets`, `examples` and `templates`. Scripts, hidden paths, links and tool configuration are excluded from imports. These checks do not guarantee that document contents or instructions are safe. Inspect trusted server-installed skills with scripts in read-only mode. Use **详情 → 导出 ZIP** for supported packages.
- Keep `.agents/skills/<name>/SKILL.md` for public skills and `.data/workspaces/<account-id>/.agents/skills/<name>/SKILL.md` for private ones. Disabled packages move to the sibling `.agents/disabled-skills`. Persist and back up **both** `.agents` and `.data`. The server needs write access to the relevant directories. On a host without a Git root, the service links the public directory into account skill directories for native discovery.
- Creating a private skill opts the account into its own working directory. The directory remains in use after disabling a skill to preserve workspace continuity. `BILU_USER_WORKSPACES=1` selects separate directories for all accounts from the outset. All users still share the OS identity and Codex process. Directory discovery and the UI do not enforce OS isolation. Use this setup only with trusted users.
- Automatic selection is up to Codex. Chat turns can include short descriptions for up to 32 enabled skills. For a specific workflow use the picker. Disabling a skill removes it from future discovery and explicit selection. Older threads can retain previously supplied instructions. Start a new conversation for a clean context.

## How it works

The Node server starts the official codex app-server over stdio and speaks its JSON-RPC protocol. The browser sends a prompt to the local server. App-server creates or resumes a Codex thread, streams thread events through Server-Sent Events, and can send command or file-change approval requests to the browser. Approve and Reject send the corresponding JSON-RPC response back to the pending app-server request. Only when the first turn of a new interactive conversation completes successfully, the server uses the Codex thread name when available. Otherwise it can make one background request with the same model to summarize the first exchange in a short title. Reported title tokens count toward usage and account limits. A failed or skipped request keeps the provisional title. Later turns and reopening the conversation never retry title generation. Manual titles and locked conversations are preserved.

Chat URLs use `/?conversation=<id>` with an optional zero-based `position`. Use the link button on a question or reply to copy its URL. These links require the owning account. Use the explicit share action to publish a snapshot. Workspace links retain the selected project and tab, task filter, usage period or archived conversation.

Conversation transcripts, usage summaries, and search indexes are saved in `.data/history.sqlite`. The sidebar loads titles in pages and requests the transcript when a conversation is opened. The workspace fetches stored counts and token buckets for the selected period. Keep the full `.data` directory on persistent storage. Stop the service before making a filesystem backup of that directory.

Switching chats leaves the previous turn running on the server. The sidebar shows which chats are generating replies or waiting for approval. Reopening a chat restores the current reply, tool progress and pending approvals. Stop and follow-up messages apply to the selected chat. Wait for a turn to finish before archiving, deleting or publishing a new shared copy of that chat.

Node serializes SQLite writes and retries temporary database locks. Normally replies go straight to SQLite. If a completed reply has to wait for a locked database or its write fails, the service records it under `.data/pending-replies/` for recovery. The service acknowledges completion after the SQLite commit. Pending files are replayed on startup if the previous process exited before that commit.

The browser stores the active conversation ID and model preferences. The model picker is populated from the app-server model/list endpoint. Codex threads are saved under the current OS user's Codex home, so the app-server process must run as the same OS user that owns the Codex login and session files. Back up both `.data` and the Codex home directory if you need to move the full history to another machine.

The local account screen supports username/password registration and login. Usernames accept 2–32 Unicode letters or digits, underscores, and hyphens. Passwords are stored as scrypt hashes and sessions use HttpOnly cookies. On first startup the app creates a registration code in .data/registration-code and prints it in the server terminal. For deployment, set CODEX_REGISTRATION_CODE in the service environment. The code is shared by people registering on that instance.

Conversation history is separated by web account, but all web accounts use the same OS-level Codex identity, project workspace, and model access. The listener defaults to 127.0.0.1. Do not expose it as a multi-user network service without per-user Codex and workspace isolation, HTTPS, and a deployment security review.

## Permissions

Threads use the read-only sandbox with on-request approvals. Codex pauses before an operation that needs write or other additional permissions. The approval card shows the requested command or permissions; approving a permission request grants only the requested subset for the current turn. Rejecting denies it, and command requests may offer to stop the turn as part of that decision. The web page does not automatically approve pending actions.

If the installation uses an API key, configure CODEX_API_KEY in the server process environment. For local ChatGPT-account use, authenticate Codex CLI on the host first. Keep credentials out of source files.

### Clarifications and forms

Interactive Web threads request `features.default_mode_request_user_input` in the start/resume configuration. This development feature was tested with Codex CLI 0.179.0. The app leaves the global Codex configuration and shared login unchanged. It asks the model to clarify consequential ambiguity, conflicting requirements, changes of plan and obvious risks before acting, and to handle routine fixes independently. The choice to ask depends on the model. If structured questions are unavailable, the instructions call for a text question.

The chat handles `item/tool/requestUserInput` and standard MCP form elicitations. The timer counts elapsed waiting time. Skipping sends an empty Codex answer map or declines the MCP form. A question never grants shell or file permissions. Action approvals remain separate. Unsubmitted non-secret answers survive switching chats in the current page only. Reloading can restore an outstanding request without the draft. Submitted answers go to the requesting tool or model and may be retained by it. URL flows, user verification and extended MCP forms are outside this implementation.

## Model selection

The model and reasoning effort selectors use the values returned by the signed-in Codex app-server, instead of a hard-coded model catalog. A selected model and effort are passed with each new turn.

### Automatic reasoning summaries

Deploy the updated code and restart the Node process. Bilu sets `summary: "auto"` on each interactive `turn/start`. No global Codex setting is required. This was verified using Codex CLI 0.179.0 against a local test provider. Check the CLI used by the service account with `codex --version`. Its generated `v2/TurnStartParams.ts` should include the summary option. Models and providers can omit summaries. Empty past entries cannot be reconstructed. Only provider-supplied summary text is shown. The existing history limits of 50 steps per reply and 4,000 characters per step apply.

## Bilu's jokes

Clicking the cat opens an invitation. Accepting it or requesting another joke starts one model call using the selected model and low reasoning effort when available. It consumes the server's Codex quota. Each joke uses a separate ephemeral thread in an empty temporary directory. The app sends a fixed writing prompt with a random topic, without the active transcript, draft or attachments. Closing the bubble hides the result. A request already sent can still consume quota.

The admin panel lists calls by account and period, with model, request time, duration, status and reported token counts. The SQLite table `joke_calls` stores metadata only. Measured usage, including any reported for failed attempts, contributes to account and workspace totals. Missing measurements appear as a dash. Joke calls do not create chat entries or increase the message count.

## Input history

With the composer empty, press ↑ to recall an earlier prompt. Use ↑ / ↓ to browse, and Esc to restore the draft before editing. The history button next to the paperclip also works on mobile. An existing chat starts with its own prompts. In a new chat the picker starts with recent prompts from your account. Select either scope in the picker. Only text is recalled. Attachments and quotes already in the composer remain unchanged. A prompt is sent only on submission.

## Conversation tools

The ring beside Send estimates context use from the most recent Codex request's total tokens and reported model context window. The breakdown sums the current turn's measured increments. A dash means no snapshot is available. At 80% the cat suggests reviewing the context. The separate weekly warning uses existing account snapshots from this page, with a threshold of three percentage points in 30 minutes within one reset period. These hints and activity animations use no model calls.

**精简当前上下文** requests native Codex compaction on the current thread. **总结并开启新会话** asks the model for a handoff and opens a new conversation containing that summary. If you switch away or start writing, use **接续总结** on the answer. Both operations can consume quota. Branches copy the selected prefix as Web messages and send its text once when starting the new thread. Original attachment contents and tool state are excluded. A branch over 500,000 serialized characters needs a summary first.

Select text and click **引用追问** to attach one excerpt to the composer. The × button removes the excerpt without editing the question. The excerpt and its source category are saved with the message and can appear in public copies of the conversation.

At startup the server checks the installed CLI's experimental JSON schemas for `additionalContext` on both `turn/start` and `turn/steer`. When supported, it opts into the experimental API, sends the excerpt as untrusted context and clears the active context set on the next unquoted input. Earlier messages remain in history. This passes the selected text itself, without a lookup by message ID. With other CLI versions or an unavailable schema, the server includes a labeled blockquote in the prompt.

Drafts, attachment references and reading positions are held in this browser's local storage under the Web account and conversation IDs. Clear site data to remove them on a shared device. The bookmark UI is retired. Existing bookmarks remain in SQLite until their source conversation is deleted. Search results include an excerpt and jump to the first matching message when opened.

Generated deliverables can be placed in the assigned per-turn directory under `.data/outputs`. The server copies up to five regular files of at most 20 MB each into the account's uploads when the turn finishes. The original files and the preview copies take disk space. No arbitrary path from a message is served. Preview accepts code blocks and uploads, with a 2 MB limit on text file previews. HTML and Markdown use a sandboxed static preview with scripts and remote assets disabled.

## File library, version review and reports

Run `npm ci` after upgrading, then restart the Node process. **我的空间 → 我的文件** lists personal uploads and generated files, with filename search, type and origin filters, preview, download and reuse. The first upgrade indexes attachment metadata from retained chats once. A file remains in the account library when a conversation is removed. Use the compare icon first on the original, then on the revision.

When a Word .docx is attached, the Web client can follow changes to its server-assigned working copy. The original upload stays available. The server checks the turn output directory every 1.1 seconds while a browser is connected. Only readable saves can appear. A fast edit may go directly to the final comparison. The sidebar animation replays differences between texts. Intermediate revisions are transient. The saved file pair can be reviewed later. Text review covers body paragraphs and text in table cells. It omits formatting, images, headers, footers and empty paragraphs. Document XML is limited to 8 MiB, live snapshots to 2 million characters and text review to 20,000 paragraphs or lines. Other Word formats are download-only.

For code, **跟随修改** displays the latest aggregate Codex patch or successful file-change items when no aggregate is available. Shell writes without patch events cannot be reconstructed automatically. Patch previews are capped at 300,000 characters and 100 entries. Wide screens open the pane automatically when available. On smaller screens use the button. **回放** animates the current comparison in document order. Wheel or touch scrolling stops playback.

Editing or regenerating starts a new text branch before the original question. Regeneration resubmits the question, its attachments and any follow-ups and can consume quota. The reply toolbar provides copy, single-answer sharing and a more menu. Public links are created only after confirming the text preview. Reopen the share dialog to revoke a link. Separate conversation links remain in the sidebar. Deleting a conversation revokes its links. Use **更多 → 执行报告** for details. Per-turn reports use elapsed server time through completion including waits, unique tool calls, and reported tokens. Cached inputs are part of input, reasoning tokens are part of output. Cache hit rate is cached input divided by total input. Missing measurements appear as dashes.

## Workspace and usage

The top bar shows the remaining percentage and reset time for the account's 5-hour and weekly Codex limits when app-server provides them. It refreshes once per minute. API-key-only sessions may not expose ChatGPT subscription limits.

The workspace page at `/workspace` summarizes the signed-in web account's stored conversations, messages, and attachments. It collects token usage from Codex usage notifications for new turns. The 7-day and 30-day views use the browser's time zone and offer CSV export. Conversations without recorded usage are excluded from the token totals. The separately displayed Codex quota is shared by the web accounts using that Codex connection.

Use the paperclip button to add up to five files per message, up to 20 MB per file. Images are attached as local image inputs. Text and source files are sent as text context; other file formats are made available under the account's local upload directory for Codex to inspect. Screenshots can also be pasted into the message box.

## Activity dashboard

The dashboard at `/admin` shows registered accounts, recent conversation titles, running tasks, joke calls and measured token usage. The account list and session list cover this server's local data. Deleting a conversation removes its contribution to stored token totals. Joke records are independent of conversations.

Filter the usage trend, model breakdown and eight highest-usage conversations by account. Unknown historical models are grouped together. Daily trends use browser-local dates for up to 30 days. Alerts cover 80% of a configured budget and today's usage exceeding twice the prior daily average over at least three preceding days.

Admins can set concurrency and daily measured Token budgets per Web account. Both default to zero (unlimited). Budgets include cached tokens, jokes, title generation and AI skill drafts, count by turn start on the server's local day, and retain usage from conversations deleted after this upgrade. They are admission checks. In-flight work can exceed the budget, and unreported usage or usage on another deployment cannot be counted. Legacy requests without a conversation ID are disabled for accounts with a daily budget.

All accounts continue to share the configured Codex login. Optionally set `BILU_USER_WORKSPACES=1` to start and resume chats in separate working directories under `.data/workspaces/<account-id>`. This changes the current directory only. The process, OS file permissions and credentials remain shared. Use only with trusted users.

Grant dashboard access to an existing web account from the project directory on the server. Use the same OS user and persistent `.data` volume as the service. For example, to grant access to `tom`, run

    npm run admin -- grant tom

Refresh the browser and open **我的空间 → 管理面板**. To revoke access, run

    npm run admin -- revoke tom

The server checks grants in `.data/admins/` by account ID on each dashboard request. All accounts, including those named `admin`, follow the same login and permission rules. Dashboard access requires an explicit grant.

## References

- Codex app-server protocol: https://learn.chatgpt.com/docs/app-server
- Codex CLI: https://learn.chatgpt.com/docs/codex-cli
