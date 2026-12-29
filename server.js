import { loadAuthState, manageAdmin } from './backend/accounts.js';
import { openHistoryStore } from './history-store.js';
import { dataDirectory, port, bindHost } from './backend/config.js';
import { openHistoryWriter } from './history-writer.js';
import { supportsQuoteContext } from './workbench.js';
import { createCodexClient } from './backend/rpc.js';
import { createStreams } from './backend/streams.js';
import { createCatalog } from './backend/model-catalog.js';
import { createApprovals } from './backend/approvals.js';
import { createTurns } from './backend/turns.js';
import { createDashboard } from './backend/dashboard.js';
import { createJokes } from './backend/jokes.js';
import { createEventHandler } from './backend/events.js';
import { createUsageRecorder } from './backend/usage.js';
import { createChat } from './backend/chat.js';
import { createConversations } from './backend/conversations.js';
import { createUploads } from './backend/uploads.js';
import { createRouter } from './backend/router.js';
import { createSkills } from './backend/skills.js';
import { createRoutines } from './backend/routines.js';
import http from 'node:http';

async function main() {
  await loadAuthState();
  const historyStore = await openHistoryStore(dataDirectory);
  historyStore.interruptStaleJokes();
  const historyWriter = await openHistoryWriter(dataDirectory, historyStore);
  historyStore.recoverCheckpoints();
  const nativeQuotes = await supportsQuoteContext();
  const client = createCodexClient({ nativeQuotes });
  const runtime = {
    historyStore,
    historyWriter,
    nativeQuotes,
    rpc: client.rpc,
    writeRpc: client.writeRpc,
    sessions: new Map(),
    streams: new Map(),
    pendingApprovals: new Map(),
    historyTurns: new Map(),
    jokeUsers: new Set(),
    transientChats: new Map(),
    archiveOperations: new Set(),
  };
  const streams = createStreams(runtime);
  const catalog = createCatalog(runtime);
  const approvals = createApprovals({ ...runtime, ...streams });
  const dashboard = createDashboard({ ...runtime, ...streams });
  const turns = createTurns({ ...runtime, ...streams, limitError: dashboard.limitError });
  const jokes = createJokes({ ...runtime, ...catalog, ...dashboard });
  const skills = createSkills({ ...runtime, ...catalog, ...dashboard });
  const events = createEventHandler({
    ...skills,
    ...runtime,
    ...streams,
    ...catalog,
    ...approvals,
    ...turns,
    ...jokes,
    recordTurnUsage: createUsageRecorder(streams),
  });
  const chat = createChat({ ...runtime, ...skills, ...streams, ...turns, ...catalog, ...dashboard });
  const routines = createRoutines({ ...runtime, ...chat });
  const conversations = createConversations(runtime);
  const uploads = createUploads(runtime);
  const route = createRouter({
    handleSkills: skills.handleSkills,
    ...runtime,
    ...streams,
    ...catalog,
    ...approvals,
    ...turns,
    ...dashboard,
    ...jokes,
    ...chat,
    handleRoutines: routines.handleRoutines,
    ...conversations,
    ...uploads,
  });
  await client.start(events);
  for (const { owner, id, archived } of historyStore.pendingArchives()) {
    void conversations.archiveConversation(owner, id, Boolean(archived)).catch((error) => {
      console.error('Could not finish pending archive:', error.message);
    });
  }

  const server = http.createServer(route);
  server.listen(port, bindHost, () => {
    console.log(`Codex assistant listening on ${bindHost}:${port}`);
    void routines.start().catch(error => console.error('Could not start scheduled tasks:', error.message));
  });
  const shutdown = () => {
    routines.stop();
    server.close();
    client.close();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

const command = process.argv[2] === '--admin' ? manageAdmin(process.argv[3], process.argv[4]) : main();
command.catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
