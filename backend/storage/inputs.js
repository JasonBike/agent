// Existing chats remain readable without importing transcripts at startup.
// Read the newest unarchived conversations via conversation_list on demand.
// Only prompt text crosses the SQLite boundary. Never send attachments, quotes,
// assistant responses, tool results or somebody else's history to the client.
export function createInputHistory(db) {
  const recent = db.prepare(`
    SELECT c.row_id FROM conversations c
    LEFT JOIN conversation_settings p ON p.conversation=c.row_id
    WHERE c.owner=? AND coalesce(p.archived,0)=0
    ORDER BY c.updated DESC,c.id DESC LIMIT 50`);
  const prompts = db.prepare(`
    SELECT m.value->>'text' AS prompt, coalesce(m.value->>'createdAt',c.created) AS sent
    FROM conversations c, json_each(c.messages) m
    WHERE c.row_id=? AND c.owner=? AND m.value->>'role'='user'
      AND NOT coalesce(m.value->>'inherited',0)
      AND NOT coalesce(m.value->>'automatic',0)
      AND coalesce(json_extract(c.messages,'$['||(m.key+1)||'].action'),'') NOT IN ('summary','compact')
      AND length(m.value->>'text') BETWEEN 1 AND 12000
    ORDER BY m.key DESC LIMIT ?`);
  return function recentInputs(owner) {
    const items = [];
    for (const { row_id } of recent.all(owner)) {
      items.push(...prompts.all(row_id, owner, 50 - items.length));
      if (items.length >= 50) break;
    }
    return items.sort((a, b) => b.sent - a.sent).map((item) => item.prompt);
  };
}
