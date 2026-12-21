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

Switching chats leaves the previous turn running on the server. The sidebar shows which chats are generating replies or waiting for approval. Reopening a chat restores the current reply, tool progress and pending approvals. Stop and follow-up messages apply to the selected chat. Wait for a turn to finish before archiving, deleting or publishing a new shared copy of that chat.

Node serializes SQLite writes and retries temporary database locks. Normally replies go straight to SQLite. If a completed reply has to wait for a locked database or its write fails, the service records it under `.data/pending-replies/` for recovery. The service acknowledges completion after the SQLite commit. Pending files are replayed on startup if the previous process exited before that commit.

The browser stores the active conversation ID and model preferences. The model picker is populated from the app-server model/list endpoint. Codex threads are saved under the current OS user's Codex home, so the app-server process must run as the same OS user that owns the Codex login and session files. Back up both `.data` and the Codex home directory if you need to move the full history to another machine.

The local account screen supports username/password registration and login. Usernames accept 2–32 Unicode letters or digits, underscores, and hyphens. Passwords are stored as scrypt hashes and sessions use HttpOnly cookies. On first startup the app creates a registration code in .data/registration-code and prints it in the server terminal. For deployment, set CODEX_REGISTRATION_CODE in the service environment. The code is shared by people registering on that instance.

Conversation history is separated by web account, but all web accounts use the same OS-level Codex identity, project workspace, and model access. The listener defaults to 127.0.0.1. Do not expose it as a multi-user network service without per-user Codex and workspace isolation, HTTPS, and a deployment security review.

## Permissions

Threads use the read-only sandbox with on-request approvals. Codex pauses before an operation that needs write or other additional permissions. The approval card shows the requested command or permissions; approving a permission request grants only the requested subset for the current turn. Rejecting denies it, and command requests may offer to stop the turn as part of that decision. The web page does not automatically approve pending actions.

If the installation uses an API key, configure CODEX_API_KEY in the server process environment. For local ChatGPT-account use, authenticate Codex CLI on the host first. Keep credentials out of source files.

## Model selection

The model and reasoning effort selectors use the values returned by the signed-in Codex app-server, instead of a hard-coded model catalog. A selected model and effort are passed with each new turn.

## Bilu's jokes

Clicking the cat opens an invitation. Accepting it or requesting another joke starts one model call using the selected model and low reasoning effort when available. It consumes the server's Codex quota. Each joke uses a separate ephemeral thread in an empty temporary directory. The app sends a fixed writing prompt with a random topic, without the active transcript, draft or attachments. Closing the bubble hides the result. A request already sent can still consume quota.

The admin panel lists calls by account and period, with model, request time, duration, status and reported token counts. The SQLite table `joke_calls` stores metadata only. Measured usage, including any reported for failed attempts, contributes to account and workspace totals. Missing measurements appear as a dash. Joke calls do not create chat entries or increase the message count.

## Workspace and usage

The top bar shows the remaining percentage and reset time for the account's 5-hour and weekly Codex limits when app-server provides them. It refreshes once per minute. API-key-only sessions may not expose ChatGPT subscription limits.

The workspace page at `/workspace` summarizes the signed-in web account's stored conversations, messages, and attachments. It collects token usage from Codex usage notifications for new turns. The 7-day and 30-day views use the browser's time zone and offer CSV export. Conversations without recorded usage are excluded from the token totals. The separately displayed Codex quota is shared by the web accounts using that Codex connection.

Use the paperclip button to add up to five files per message, up to 20 MB per file. Images are attached as local image inputs. Text and source files are sent as text context; other file formats are made available under the account's local upload directory for Codex to inspect. Screenshots can also be pasted into the message box.

## Activity dashboard

The read-only dashboard at `/admin` shows registered accounts, recent conversation titles, running tasks, joke calls and measured token usage. The account list and session list cover this server's local data. Deleting a conversation removes its contribution to stored token totals. Joke records are independent of conversations.

Grant dashboard access to an existing web account from the project directory on the server. Use the same OS user and persistent `.data` volume as the service. For example, to grant access to `tom`, run

    npm run admin -- grant tom

Refresh the browser and open **我的空间 → 管理面板**. To revoke access, run

    npm run admin -- revoke tom

The server checks grants in `.data/admins/` by account ID on each dashboard request. All accounts, including those named `admin`, follow the same login and permission rules. Dashboard access requires an explicit grant.

## References

- Codex app-server protocol: https://learn.chatgpt.com/docs/app-server
- Codex CLI: https://learn.chatgpt.com/docs/codex-cli
