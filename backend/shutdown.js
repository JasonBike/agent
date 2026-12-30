const defaultWait = 30 * 60 * 1000;
const finalizationMs = 15000;

export function shutdownTimeout(value = process.env.BILU_SHUTDOWN_TIMEOUT_MS) {
  if (value === undefined || value === '') return defaultWait;
  const timeout = Number(value);
  if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 2147483647)
    throw new Error('BILU_SHUTDOWN_TIMEOUT_MS 必须是 1 到 2147483647 之间的毫秒数。');
  return timeout;
}

// A disconnected SSE client can leave a chat running. Track the work promises,
// including children such as a title update or scheduled result write, not sockets.
export function createShutdown(timeout = shutdownTimeout()) {
  const pending = new Set(), lateRequests = new Set();
  let deadline = null, restart = false;
  function track(promise, http = false) {
    // Requests for progress and health during draining must not extend the
    // grace period indefinitely. Finish them after closing the listener.
    const group = http && deadline !== null ? lateRequests : pending;
    group.add(promise);
    const done = () => group.delete(promise);
    promise.then(done, done);
    return promise;
  }

  async function idle(group = pending) {
    while (group.size) await Promise.allSettled([...group]);
  }

  function status() {
    return { draining: deadline !== null, drainDeadline: deadline };
  }

  function install({ server, client, routines, historyWriter, historyStore, control }) {
    function exit(code) {
      if (restart) {
        console.log('Restarting AgentWeb with the updated code.');
        process.execve(process.execPath, [process.execPath, ...process.execArgv, ...process.argv.slice(1)], process.env);
      }
      process.exit(code);
    }

    async function drain() {
      routines.stop();
      console.log('Draining AgentWeb until at most ' + new Date(deadline).toISOString());
      let timer;
      const expired = await Promise.race([
        idle().then(() => false),
        new Promise(resolve => { timer = setTimeout(() => resolve(true), timeout); }),
      ]);
      clearTimeout(timer);
      if (expired) console.warn('Grace period expired. Interrupting remaining tasks and saving partial replies.');

      // Stop accepting HTTP only now. Before the deadline clients must be able
      // to reconnect, answer approvals, steer and stop their running turns.
      const closed = new Promise(resolve => server.close(resolve));
      const watchdog = setTimeout(() => {
        console.error('Finalization timed out. Pending replies and checkpoints will be recovered at startup.');
        server.closeAllConnections();
        exit(1);
      }, finalizationMs);
      // When time runs out, the transport's disconnect handler ends the SSE
      // streams and saves interrupted turns. Wait for the owning requests too.
      await client.close();
      await Promise.all([idle(), idle(lateRequests)]);
      server.closeIdleConnections();
      await closed;
      await historyWriter.enqueue(() => {});
      historyStore.close();
      await control?.close();
      clearTimeout(watchdog);
      exit(0);
    }

    function request(shouldRestart) {
      if (deadline !== null) {
        // A later stop overrides a restart, never the other way around.
        if (!shouldRestart) restart = false;
        return restart;
      }
      restart = shouldRestart;
      deadline = Date.now() + timeout;
      drain().catch(error => {
        console.error('Could not finish shutdown:', error.message);
        process.exit(1);
      });
      return restart;
    }

    process.on('SIGTERM', () => request(false));
    process.on('SIGINT', () => request(false));
    if (control) {
      process.on('SIGHUP', () => request(true));
      control.ready(() => request(true));
    }
  }

  return { status, track, install };
}
