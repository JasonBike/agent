// The base transcript ends with a running assistant placeholder. Checkpoints
// only replace this tail, including any user messages received during the turn.
// Final writes remove the checkpoint in the same transaction as usage accounting.
export function createCheckpoints(db) {
  const bind = db.prepare('UPDATE conversations SET thread=? WHERE owner=? AND id=? AND revision=?');
  const save = db.prepare(`INSERT OR REPLACE INTO reply_checkpoints
    (conversation,revision,owner,updated,title,tail,supplements,minute,model,total,input,cached,output,reasoning)
    SELECT row_id,revision,owner,?,?,?,?,?,?,?,?,?,?,?
    FROM conversations WHERE owner=? AND id=? AND revision=?`);
  const get = db.prepare('SELECT title,updated,tail FROM reply_checkpoints WHERE conversation=? AND revision=?');
  const remove = db.prepare('DELETE FROM reply_checkpoints WHERE conversation=?');
  const list = db.prepare(
    'SELECT c.owner,c.id FROM reply_checkpoints k JOIN conversations c ON c.row_id=k.conversation AND c.revision=k.revision'
  );
  return {
    bindThread({ threadId, ownerId, id, revision }) {
      if (!bind.run(threadId, ownerId, id, revision).changes) throw new Error('对话已更新，请重新打开。');
    },
    save({ conversation, reply, steerMessages }) {
      const { ownerId, id, revision, updatedAt, title } = conversation;
      const usage = reply.usage;
      if (reply.status !== 'running') return;
      save.run(
        updatedAt,
        title,
        JSON.stringify([...steerMessages, reply]),
        steerMessages.length,
        Math.floor(reply.createdAt / 60000),
        reply.model || '模型未知',
        usage?.totalTokens ?? null,
        usage?.inputTokens || 0,
        usage?.cachedInputTokens || 0,
        usage?.outputTokens || 0,
        usage?.reasoningOutputTokens || 0,
        ownerId,
        id,
        revision
      );
    },
    restore(rowId, conversation) {
      const row = get.get(rowId, conversation.revision);
      if (row && conversation.messages.at(-1)?.status === 'running') {
        conversation.messages.splice(-1, 1, ...JSON.parse(row.tail));
        if (!conversation.customTitle) conversation.title = row.title;
        conversation.updatedAt = row.updated;
      }
      return conversation;
    },
    remove(rowId) {
      remove.run(rowId);
    },
    list() {
      return list.all();
    },
  };
}
