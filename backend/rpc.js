import { spawn } from 'node:child_process';
import { root } from './config.js';
import readline from 'node:readline';

// Keep one transport per instance. Replace a failed child only for new calls:
// replaying a command or approval after an ambiguous failure is unsafe.
function createCodexClient({ nativeQuotes, launch = spawn }) {
  const pending = new Map();
  let processHandle,
    ready,
    handlers,
    stopped = false,
    sequence = 0;

  function writeRpc(message) {
    if (!processHandle?.stdin.writable) throw new Error('Codex app-server is not available');
    processHandle.stdin.write(JSON.stringify(message) + '\n');
  }

  function request(method, params, timeoutMs) {
    const id = ++sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error('Codex request timed out: ' + method));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      try {
        writeRpc({ id, method, params });
      } catch (error) {
        clearTimeout(timer);
        pending.delete(id);
        reject(error);
      }
    });
  }

  function receive(message) {
    if (message.method) return handlers.onMessage(message);
    const entry = pending.get(message.id);
    if (!entry) return;
    pending.delete(message.id);
    clearTimeout(entry.timer);
    if (message.error) entry.reject(new Error(message.error.message || 'Codex request failed'));
    else entry.resolve(message.result);
  }

  function disconnect(child, error) {
    if (child !== processHandle) return;
    processHandle = null;
    ready = null;
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
    pending.clear();
    handlers.onDisconnect(error);
  }

  function connect() {
    if (stopped) throw new Error('Codex client is closed');
    if (ready) return ready;
    const child = (processHandle = launch('codex', ['app-server', '--listen', 'stdio://'], {
      cwd: root,
      env: process.env,
      stdio: ['pipe', 'pipe', 'inherit'],
    }));
    child.stdin.on('error', (error) => {
      disconnect(child, error);
      child.kill();
    });
    const lines = readline.createInterface({ input: child.stdout });
    lines.on('line', (line) => {
      if (child !== processHandle) return;
      try {
        receive(JSON.parse(line));
      } catch (error) {
        console.error('Invalid Codex app-server message:', error.message);
      }
    });
    child.once('error', (error) => disconnect(child, error));
    child.once('close', (code) =>
      disconnect(child, new Error('Codex app-server exited (' + (code ?? 'unknown') + ')'))
    );
    ready = request(
      'initialize',
      {
        clientInfo: { name: 'agentweb', title: '比鲁', version: '1.0.0' },
        ...(nativeQuotes ? { capabilities: { experimentalApi: true } } : {}),
      },
      30000
    )
      .then(() => {
        if (child !== processHandle) throw new Error('Codex disconnected');
        writeRpc({ method: 'initialized', params: {} });
      })
      .catch((error) => {
        disconnect(child, error);
        child.kill();
        throw error;
      });
    return ready;
  }
  return {
    start(events) {
      handlers = events;
      return connect();
    },
    async rpc(method, params = {}, timeoutMs = 30000) {
      await connect();
      return request(method, params, timeoutMs);
    },
    writeRpc,
    close() {
      stopped = true;
      processHandle?.kill('SIGTERM');
    },
  };
}

export { createCodexClient };
