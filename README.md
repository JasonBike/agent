# 比鲁

A local Codex workspace with streamed activity, collapsible steps, and real approval cards.

## Run

Requires Node.js 24+ and the Codex CLI installed and authenticated on the same machine.

    npm ci
    npm start

Open http://127.0.0.1:4173/. Node serves the page, assets, APIs, uploads, and live responses on one listener. Codex app-server communicates with Node over standard input and output. It needs no separate inbound port.

For a container or a LAN deployment, set `BIND_HOST=0.0.0.0` and set `APP_ORIGIN` to the exact browser-facing origin, including the scheme and a non-default port, for example `http://192.168.1.10:4173`. Publish TCP 4173 for the app. `PORT` overrides the default port when needed. Load these settings into the process environment before running `npm start`.

## How it works

The Node server starts the official codex app-server over stdio and speaks its JSON-RPC protocol. The browser sends a prompt to the local server. App-server creates or resumes a Codex thread, streams thread events through Server-Sent Events, and can send command or file-change approval requests to the browser. Approve and Reject send the corresponding JSON-RPC response back to the pending app-server request. Conversation titles are read from Codex thread metadata and follow app-server name updates.

Conversation transcripts, usage summaries, and search indexes are saved in `.data/history.sqlite`. The sidebar loads titles in pages and requests the transcript when a conversation is opened. The workspace fetches stored counts and token buckets for the selected period. Keep the full `.data` directory on persistent storage. Stop the service before making a filesystem backup of that directory.

Node serializes SQLite writes and retries temporary database locks. Normally replies go straight to SQLite. If a completed reply has to wait for a locked database or its write fails, the service records it under `.data/pending-replies/` for recovery. The service acknowledges completion after the SQLite commit. Pending files are replayed on startup if the previous process exited before that commit.

The browser stores the active conversation ID and model preferences. The model picker is populated from the app-server model/list endpoint. Codex threads are saved under the current OS user's Codex home, so the app-server process must run as the same OS user that owns the Codex login and session files. Back up both `.data` and the Codex home directory if you need to move the full history to another machine.

The local account screen supports username/password registration and login. Usernames accept 2–32 Unicode letters or digits, underscores, and hyphens. Passwords are stored as scrypt hashes and sessions use HttpOnly cookies. On first startup the app creates a registration code in .data/registration-code and prints it in the server terminal. For deployment, set CODEX_REGISTRATION_CODE in the service environment. The code is shared by people registering on that instance.

Conversation history is separated by web account, but all web accounts use the same OS-level Codex identity, project workspace, and model access. The listener defaults to 127.0.0.1. Do not expose it as a multi-user network service without per-user Codex and workspace isolation, HTTPS, and a deployment security review.

## Permissions

Threads use the read-only sandbox with on-request approvals. Codex pauses before an operation that needs write or other additional permissions. The approval card shows the requested command or permissions; approving a permission request grants only the requested subset for the current turn. Rejecting denies it, and command requests may offer to stop the turn as part of that decision. The web page does not automatically approve pending actions.

If the installation uses an API key, configure CODEX_API_KEY in the server process environment. For local ChatGPT-account use, authenticate Codex CLI on the host first. Keep credentials out of source files.

## Model selection

The model and reasoning effort selectors use the values returned by the signed-in Codex app-server, instead of a hard-coded model catalog. A selected model and effort are passed with each new turn.

The top bar shows the remaining percentage and reset time for the account's 5-hour and weekly Codex limits when app-server provides them. It refreshes once per minute. API-key-only sessions may not expose ChatGPT subscription limits.

The workspace page at `/workspace` summarizes the signed-in web account's stored conversations, messages, and attachments. It collects token usage from Codex usage notifications for new turns. The 7-day and 30-day views use the browser's time zone and offer CSV export. Conversations without recorded usage are excluded from the token totals. The separately displayed Codex quota is shared by the web accounts using that Codex connection.

Use the paperclip button to add up to five files per message, up to 20 MB per file. Images are attached as local image inputs. Text and source files are sent as text context; other file formats are made available under the account's local upload directory for Codex to inspect. Screenshots can also be pasted into the message box.

## Activity dashboard

The read-only dashboard at `/admin` shows registered accounts, recent conversation titles, running tasks and measured token usage. The account list and session list cover this server's local data. Deleting a conversation removes its contribution to stored token totals.

At startup the server creates the reserved `admin` account if needed. Sign in as `admin` and open **我的空间 → 管理面板**. The randomly generated password is in `.data/admin-initial-password` with mode `0600`. To choose the initial password yourself, set `BILU_ADMIN_PASSWORD` (8–200 characters) in the server environment before the first start. With this option the server stores only the salted password hash. Later restarts use the saved account and password hash.

For upgrades, a previously designated `admin` account keeps its credentials and rights. Other usernames have ordinary access. If an older instance already has an unverified account named `admin`, the dashboard stays disabled. Verify ownership before enabling it. List existing usernames and IDs with this command.

    node -e "for (const u of require('./.data/accounts.json').users) console.log(u.username || u.email, u.id)"

For that one-time migration, set `BILU_ADMIN_ID` to the verified `admin` account's ID or put it in `.data/admin-user-id`, then restart. The environment variable takes precedence. Once migrated, the server remembers the administrator in `.data/accounts.json`.

## References

- Codex app-server protocol: https://learn.chatgpt.com/docs/app-server
- Codex CLI: https://learn.chatgpt.com/docs/codex-cli
