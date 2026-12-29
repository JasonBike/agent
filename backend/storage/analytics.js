const tokenFields = ['totalTokens', 'inputTokens', 'cachedInputTokens', 'outputTokens', 'reasoningOutputTokens'];
const usageColumns = 'total, input, cached, output, reasoning, turns';

function contributions(messages) {
  let prompts = 0;
  let unmeasured = 0;
  const attachments = new Set();
  const minutes = new Map();
  const models = [];
  for (const message of messages) {
    if (message.inherited) continue;
    for (const { id } of message.attachments || []) if (id) attachments.add(id);
    if (message.role === 'user') {
      prompts++;
    } else if (message.usage && message.createdAt) {
      const minute = Math.floor(message.createdAt / 60000);
      const row = minutes.get(minute) || [0, 0, 0, 0, 0, 0];
      for (const [index, field] of tokenFields.entries()) row[index] += message.usage[field] || 0;
      row[5]++;
      models.push([minute, message.model || '模型未知', message.usage.totalTokens]);
      minutes.set(minute, row);
    } else if (message.status !== 'running') {
      unmeasured++;
    }
  }
  return {
    prompts,
    unmeasured,
    attachments: [...attachments],
    minutes: [...minutes],
    models,
    status: messages.at(-1)?.status,
  };
}

export function createAnalytics(db) {
  const accounts = db.prepare(`INSERT INTO account_stats VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(owner) DO UPDATE SET conversations = conversations + excluded.conversations,
    prompts = prompts + excluded.prompts, attachments = attachments + excluded.attachments,
    unmeasured = unmeasured + excluded.unmeasured`);
  const attachment = db.prepare('SELECT refs FROM attachment_refs WHERE owner = ? AND id = ?');
  const setAttachment = db.prepare(
    'INSERT INTO attachment_refs VALUES (?, ?, ?) ON CONFLICT(owner,id) DO UPDATE SET refs = excluded.refs'
  );
  const deleteAttachment = db.prepare('DELETE FROM attachment_refs WHERE owner = ? AND id = ?');
  const minutes =
    db.prepare(`INSERT INTO token_minutes (owner, minute, ${usageColumns}) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(owner,minute) DO UPDATE SET total = total + excluded.total, input = input + excluded.input,
    cached = cached + excluded.cached, output = output + excluded.output, reasoning = reasoning + excluded.reasoning,
    turns = turns + excluded.turns`);
  const deleteMinute = db.prepare('DELETE FROM token_minutes WHERE owner = ? AND minute = ? AND turns = 0');
  const summary = db.prepare(
    'SELECT conversations, prompts + (SELECT coalesce(sum(supplements),0) FROM reply_checkpoints WHERE owner=account_stats.owner) AS prompts, attachments, unmeasured FROM account_stats WHERE owner = ?'
  );
  const usageRange = db.prepare(
    `SELECT minute, ${usageColumns} FROM measured_usage WHERE owner = ? AND minute BETWEEN ? AND ?`
  );
  const accountUsage = db.prepare(`SELECT owner, SUM(total) AS totalTokens, SUM(input) AS inputTokens,
    SUM(output) AS outputTokens, SUM(cached) AS cachedInputTokens, SUM(reasoning) AS reasoningOutputTokens,
    SUM(turns) AS measuredTurns FROM measured_usage WHERE minute BETWEEN ? AND ? GROUP BY owner`);
  const startJoke = db.prepare(
    "INSERT INTO joke_calls (owner, model, started, status) VALUES (?, ?, ?, 'running')"
  );
  const finishJoke = db.prepare(`UPDATE joke_calls SET model=?, status=?, duration=?,
    total=?, input=?, cached=?, output=?, reasoning=? WHERE id=?`);
  const jokeTotals = db.prepare(`SELECT owner, COUNT(*) AS calls, SUM(status='completed') AS completed,
    SUM(status='running') AS running, COUNT(total) AS measured, SUM(total) AS totalTokens
    FROM joke_calls WHERE started >= ? GROUP BY owner`);
  const jokeColumns = `SELECT owner, model, started, duration, status,
    total AS totalTokens, input AS inputTokens, output AS outputTokens FROM joke_calls`;
  const allJokes = db.prepare(`${jokeColumns} WHERE started >= ? ORDER BY started DESC, id DESC LIMIT ? OFFSET ?`);
  const userJokes = db.prepare(
    `${jokeColumns} WHERE owner=? AND started >= ? ORDER BY started DESC, id DESC LIMIT ? OFFSET ?`
  );
  const latestActivity = db.prepare(`SELECT c.updated AS updatedAt, COALESCE(p.title, c.title) AS title
    FROM live_conversations c LEFT JOIN conversation_settings p ON p.conversation=c.row_id
    WHERE c.owner=? ORDER BY c.updated DESC, c.id DESC LIMIT 1`);
  function updateContributions(owner, previous, next) {
    let attachmentChange = 0;
    const oldIds = new Set(previous?.attachments);
    const newIds = new Set(next?.attachments);
    for (const id of new Set([...oldIds, ...newIds])) {
      const delta = Number(newIds.has(id)) - Number(oldIds.has(id));
      if (!delta) continue;
      const count = attachment.get(owner, id)?.refs || 0;
      if (count + delta > 0) setAttachment.run(owner, id, count + delta);
      else deleteAttachment.run(owner, id);
      attachmentChange += Number(count + delta > 0) - Number(count > 0);
    }
    accounts.run(
      owner,
      Number(Boolean(next)) - Number(Boolean(previous)),
      (next?.prompts || 0) - (previous?.prompts || 0),
      attachmentChange,
      (next?.unmeasured || 0) - (previous?.unmeasured || 0)
    );

    const before = new Map(previous?.minutes);
    const after = new Map(next?.minutes);
    for (const minute of new Set([...before.keys(), ...after.keys()])) {
      const old = before.get(minute);
      const current = after.get(minute);
      const delta = Array.from({ length: 6 }, (_, index) => (current?.[index] || 0) - (old?.[index] || 0));
      if (delta.every((count) => count === 0)) continue;
      minutes.run(owner, minute, ...delta);
      if (!current) deleteMinute.run(owner, minute);
    }
  }

  // Limit the page before reading its per-conversation usage breakdown.
  const activityColumns = `SELECT c.id, c.owner, c.updated AS updatedAt, c.stats,
    COALESCE(p.title, c.title) AS title, COALESCE(p.archived, 0) AS archived,
    coalesce(json_extract(c.stats, '$.status'),json_extract(c.messages,'$[#-1].status')) AS status
    FROM live_conversations c LEFT JOIN conversation_settings p ON p.conversation=c.row_id`;
  const allActivity = db.prepare(`${activityColumns} WHERE c.updated>=?
    ORDER BY c.updated DESC, c.row_id DESC LIMIT ? OFFSET ?`);
  const userActivity = db.prepare(`${activityColumns} WHERE c.owner=? AND c.updated>=?
    ORDER BY c.updated DESC, c.id DESC LIMIT ? OFFSET ?`);

  const keepUsage = db.prepare(`INSERT INTO removed_usage VALUES (?, ?, ?)
    ON CONFLICT(owner,minute) DO UPDATE SET total=total+excluded.total`);
  const spent = db.prepare(`SELECT COALESCE(SUM(total),0) AS spent FROM (
    SELECT total FROM measured_usage WHERE owner=? AND minute>=?
    UNION ALL SELECT total FROM removed_usage WHERE owner=? AND minute>=?)`);
  const limits = db.prepare('SELECT concurrency,daily FROM account_limits WHERE owner=?');
  const setLimits = db.prepare('INSERT OR REPLACE INTO account_limits VALUES (?,?,?)');
  const daily = db.prepare(`SELECT minute, SUM(input) AS input, SUM(output) AS output
    FROM measured_usage WHERE minute>=? AND (?='' OR owner=?) GROUP BY minute ORDER BY minute`);
  // Aggregate only the compact counters. Legacy conversations have no per-turn model name.
  const ranking = db.prepare(`SELECT coalesce(p.title,c.title) AS title,c.owner,
    sum(json_extract(m.value,'$[1][0]')) AS total FROM live_conversations c
    LEFT JOIN conversation_settings p ON c.row_id=p.conversation,
    json_each(c.stats,'$.minutes') m
    WHERE c.updated>=?*60000 AND (?='' OR c.owner=?) AND json_extract(m.value,'$[0]')>=?
    GROUP BY c.row_id ORDER BY total DESC LIMIT 8`);
  const breakdown = db.prepare(`SELECT model,SUM(tokens) AS total FROM (
    SELECT json_extract(m.value,'$[1]') AS model,json_extract(m.value,'$[2]') AS tokens
    FROM live_conversations c,json_each(c.stats,'$.models') m
    WHERE c.updated>=?*60000 AND (?='' OR c.owner=?) AND json_extract(m.value,'$[0]')>=?
    UNION ALL SELECT model,total FROM title_usage WHERE minute>=? AND (?='' OR owner=?)
    UNION ALL SELECT model,total FROM skill_usage WHERE minute>=? AND (?='' OR owner=?)
    UNION ALL SELECT model,total FROM joke_calls WHERE started>=?*60000 AND (?='' OR owner=?) AND total IS NOT NULL
    ) GROUP BY model ORDER BY total DESC`);
  return {
    contributions,
    updateContributions,
    keepUsage,
    methods: {
      limits(owner, start) {
        return { concurrency: 0, daily: 0, ...limits.get(owner), ...spent.get(owner, start, owner, start) };
      },
      setLimits(owner, concurrency, budget) {
        setLimits.run(owner, concurrency, budget);
      },
      insights(owner, since, dayStart) {
        return {
          daily: daily.all(dayStart, owner, owner),
          ranking: ranking.all(since, owner, owner, since),
          models: breakdown.all(since, owner, owner, since, since, owner, owner, since, owner, owner, since, owner, owner),
        };
      },
      stats(owner) {
        return summary.get(owner);
      },
      interruptStaleJokes() {
        db.exec("UPDATE joke_calls SET status='interrupted' WHERE status='running'");
      },
      recordTitleUsage(owner, minute, { model, usage }) {
        db.prepare('INSERT INTO title_usage VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
          .run(owner, minute, model, ...tokenFields.map(key => usage[key]));
      },
      recordSkillUsage(owner, minute, { model, usage }) {
        db.prepare('INSERT INTO skill_usage VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
          .run(owner, minute, model, ...tokenFields.map(key => usage[key]));
      },
      startJoke(owner, model, started) {
        return startJoke.run(owner, model, started).lastInsertRowid;
      },
      finishJoke(id, { model, status, duration, usage }) {
        finishJoke.run(model, status, duration, ...tokenFields.map((key) => usage?.[key] ?? null), id);
      },
      jokeTotals(since) {
        return jokeTotals.all(since);
      },
      jokeActivity(owner, since, limit, offset) {
        return owner ? userJokes.all(owner, since, limit, offset) : allJokes.all(since, limit, offset);
      },
      accountUsage(startMinute, endMinute) {
        return accountUsage.all(startMinute, endMinute);
      },
      latestActivity(owner) {
        return latestActivity.get(owner);
      },
      activity(owner, since, limit, offset) {
        return owner ? userActivity.all(owner, since, limit, offset) : allActivity.all(since, limit, offset);
      },
      usage(owner, startMinute, endMinute) {
        return usageRange.iterate(owner, startMinute, endMinute);
      },
    },
  };
}
