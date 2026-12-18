// The live view and saved history use the same definition of one tool call.
function tool(title, subject, detail) {
  return { isTool: true, title, subject: String(subject || '').replace(/\s+/g, ' ').trim().slice(0, 180), detail };
}

function commandStep(item) {
  const action = item.commandActions?.[0];
  const exitCode = item.exitCode ?? item.exit_code;
  const detail = [
    item.command && `操作内容：${item.command}`,
    item.cwd && `位置：${item.cwd}`,
    item.aggregatedOutput || item.aggregated_output,
    exitCode != null && `退出码：${exitCode}`,
  ].filter(Boolean).join('\n\n');
  if (action?.type === 'read') return tool('读取文件', action.name || action.path, detail);
  if (action?.type === 'listFiles') return tool('查看目录', action.path, detail);
  if (action?.type === 'search') return tool('搜索文件', action.query || action.path, detail);
  return tool('执行命令', item.command, detail);
}

function describeItem(item) {
  const type = String(item.type || '').replace(/_([a-z])/g, (_, letter) => letter.toUpperCase());
  switch (type) {
    case 'commandExecution':
      return commandStep(item);
    case 'mcpToolCall':
    case 'dynamicToolCall':
    case 'collabAgentToolCall': {
      const name = [item.server || item.namespace, item.tool].filter(Boolean).join(' · ');
      const detail = JSON.stringify({
        arguments: item.arguments, result: item.result ?? item.contentItems ?? item.agentsStates, error: item.error,
      }, null, 2);
      return tool('调用工具', name, detail === '{}' ? '' : detail);
    }
    case 'webSearch':
      return tool('搜索网页', item.query, item.query || '');
    case 'fileChange':
      return tool('修改文件', item.changes?.[0]?.path, JSON.stringify(item.changes || [], null, 2));
    case 'imageGeneration':
      return tool('生成图片', '', item.prompt || item.description || item.revisedPrompt || '');
    case 'imageView':
      return tool('查看图片', item.path, item.path || '');
    case 'sleep':
      return tool('等待', '', '');
    case 'reasoning': {
      const summary = Array.isArray(item.summary)
        ? item.summary.map(part => typeof part === 'string' ? part : part?.text || part?.summary).filter(Boolean).join('\n')
        : item.summary;
      return { title: '思考过程', detail: typeof summary === 'string' ? summary : '' };
    }
    case 'plan':
    case 'todoList':
      return { title: '整理步骤', detail: item.text || JSON.stringify(item.items || [], null, 2) };
    case 'error':
      return { title: '遇到问题', detail: item.message || '' };
    default:
      return { title: '处理内容', detail: JSON.stringify(item, null, 2) };
  }
}

export function activityStep(event) {
  const item = event.item;
  const description = describeItem(item);
  const failed = item.type === 'error' || item.success === false || ['failed', 'declined'].includes(item.status);
  const complete = event.type === 'item.completed' || event.type === 'item/completed' || item.status === 'completed';
  return {
    id: item.id,
    ...description,
    isTool: Boolean(description.isTool),
    detail: String(description.detail || ''),
    status: failed ? 'error' : complete ? 'done' : 'running',
    startedAtMs: item.startedAtMs,
    completedAtMs: item.completedAtMs,
    durationMs: item.durationMs ?? item.duration_ms,
  };
}
