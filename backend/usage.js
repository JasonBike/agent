const tokenFields = ['totalTokens', 'inputTokens', 'cachedInputTokens', 'outputTokens', 'reasoningOutputTokens'];

function readTokenUsage(value) {
  if (!Number.isSafeInteger(value?.totalTokens) || value.totalTokens < 0) return null;
  return Object.fromEntries(
    tokenFields.map((field) => {
      const count = value[field];
      return [field, Number.isSafeInteger(count) && count >= 0 ? count : 0];
    })
  );
}

function createUsageRecorder({ sendToThread, scheduleHistoryCheckpoint }) {
  function recordTurnUsage(session, { turnId, tokenUsage }) {
    const total = readTokenUsage(tokenUsage?.total);
    if (!session || !total) return;
    const previous = session.tokenTotal;
    session.tokenTotal = total;
    const run = session.historyTurn;
    if (!run || run.saved || !turnId || turnId !== session.turnId) return;

    // Restored thread totals act as a baseline. The first live event can supply
    // its own increment when the installed CLI sends no restored snapshot.
    const delta =
      previous && total.totalTokens >= previous.totalTokens
        ? Object.fromEntries(tokenFields.map((field) => [field, Math.max(0, total[field] - previous[field])]))
        : readTokenUsage(tokenUsage.last) || (!run.hadThread ? total : null);
    if (!delta) return;
    const current = run.reply.usage;
    run.reply.usage = Object.fromEntries(
      tokenFields.map((field) => [field, (current?.[field] || 0) + delta[field]])
    );
    const last = readTokenUsage(tokenUsage.last);
    if (last) {
      const window = tokenUsage.modelContextWindow;
      run.reply.context = {
        tokens: last.totalTokens,
        window: Number.isSafeInteger(window) && window > 0 ? window : null,
      };
    }
    sendToThread(session.threadId, { type: 'usage', usage: run.reply.usage, context: run.reply.context });
    scheduleHistoryCheckpoint(run);
  }

  return recordTurnUsage;
}
export { readTokenUsage, tokenFields, createUsageRecorder };
