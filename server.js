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
import { createShutdown } from './backend/shutdown.js';
import { openRestartControl, requestRestart } from './backend/restart.js';

async function main() {
  const shutdown = createShutdown();
  const { track } = shutdown;
  await loadAuthState();
  const control = await openRestartControl();
  const historyStore = await openHistoryStore(dataDirectory);
  historyStore.interruptStaleJokes();
  const historyWriter = await openHistoryWriter(dataDirectory, historyStore);
  historyStore.recoverCheckpoints();
  const nativeQuotes = await supportsQuoteContext();
  const client = createCodexClient({ nativeQuotes });
  const runtime = {
    track,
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
    shutdown,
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
    void track(conversations.archiveConversation(owner, id, Boolean(archived))).catch((error) => {
      console.error('Could not finish pending archive:', error.message);
    });
  }

  const server = http.createServer((request, response) => {
    void track(route(request, response), true).catch(error => {
      console.error('HTTP request failed:', error.message);
      response.destroy();
    });
  });
  server.once('error', error => {
    console.error('AgentWeb server error:', error.message);
    void client.close().finally(() => process.exit(1));
  });
  server.listen(port, bindHost, () => {
    shutdown.install({ server, client, routines, historyWriter, historyStore, control });
    console.log(`Codex assistant listening on ${bindHost}:${port}`);
    void track(routines.start()).catch(error => console.error('Could not start scheduled tasks:', error.message));
  });
}

const command = process.argv[2] === '--admin' ? manageAdmin(process.argv[3], process.argv[4])
  : process.argv[2] === '--restart' ? requestRestart() : main();
command.catch((error) => {
  console.error(error.message);
  process.exit(1);
});
