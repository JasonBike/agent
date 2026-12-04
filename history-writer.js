import { createHash } from 'node:crypto';
import { mkdir, opendir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

function isLockError(error) {
  const code = Number.isInteger(error.errcode) ? error.errcode & 255 : null;
  return code === 5 || code === 6 || error.code === 'SQLITE_BUSY' || error.code === 'SQLITE_LOCKED';
}

async function writeWithRetry(work, onLocked) {
  let backoff = 80;
  while (true) {
    try { return work(); }
    catch (error) {
      if (!isLockError(error)) throw error;
      onLocked();
      await delay(backoff);
      backoff = Math.min(backoff * 2, 1500);
    }
  }
}

export async function openHistoryWriter(dataDirectory, store) {
  const directory = path.join(dataDirectory, 'pending-replies');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  let tail = Promise.resolve();
  let waitingForLock = false;
  const pendingFinalWrites = new Set();
  const blocked = new Set();

  function markLocked() {
    waitingForLock = true;
    for (const stage of pendingFinalWrites) stage();
  }

  function enqueue(work) {
    const job = tail.then(() => writeWithRetry(work, markLocked)).finally(() => {
      waitingForLock = false;
    });
    tail = job.catch(() => {});
    return job;
  }

  function keyFor(conversation) {
    return createHash('sha256').update(conversation.ownerId).update('\0').update(conversation.id).digest('hex');
  }

  async function removePending(file) {
    try { await unlink(file); }
    catch (error) {
      if (error.code !== 'ENOENT') console.error('Could not remove committed reply from recovery directory:', error.message);
    }
  }

  // Replay before accepting new requests. A crash after COMMIT but before
  // unlink is safe because replay ignores an equal or newer stored revision.
  for await (const entry of await opendir(directory)) {
    if (!entry.isFile() || !/^[a-f0-9]{64}\.json$/.test(entry.name)) continue;
    const file = path.join(directory, entry.name);
    const conversation = JSON.parse(await readFile(file, 'utf8'));
    if (entry.name !== `${keyFor(conversation)}.json`) throw new Error('Invalid pending reply filename');
    await enqueue(() => store.save([conversation], { recover: true }));
    await removePending(file);
  }

  async function saveFinal(conversation) {
    const key = keyFor(conversation);
    const file = path.join(directory, `${key}.json`);
    const temp = `${file}.${process.pid}.tmp`;
    let staged;
    const stageOnFailure = () => {
      if (staged) return;
      staged = (async () => {
        await writeFile(temp, JSON.stringify(conversation), { mode: 0o600, flush: true });
        await rename(temp, file);
        blocked.add(key);
        return true;
      })().catch(error => {
        console.error('Could not record reply for recovery:', error.message);
        return false;
      });
    };
    pendingFinalWrites.add(stageOnFailure);
    if (waitingForLock) stageOnFailure();
    try {
      await enqueue(() => store.save([conversation]));
    } catch (error) {
      stageOnFailure();
      await staged;
      throw error;
    } finally {
      pendingFinalWrites.delete(stageOnFailure);
    }
    if (await staged) {
      blocked.delete(key);
      await removePending(file);
    }
  }

  return { enqueue, saveFinal, hasPending: (conversation) => blocked.has(keyFor(conversation)) };
}
