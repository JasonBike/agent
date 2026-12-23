import { questionMethod, elicitationMethod, questionFields, questionResponse } from '../public/confirmation.js';
import { randomUUID } from 'node:crypto';
import { readJson } from './http.js';

const approvalMethods = new Set([
  'item/commandExecution/requestApproval',
  'item/fileChange/requestApproval',
  'item/permissions/requestApproval',
  questionMethod,
  elicitationMethod,
]);

function clientRequest(approval) {
  const { webId, method, params, startedAt } = approval;
  return { type: 'approval', requestId: webId, method, params, startedAt };
}

function createApprovals({ sessions, pendingApprovals, writeRpc, sendToThread }) {
  function approvalRequest(message) {
    const { id, method, params } = message;
    const threadId = params?.threadId;
    if (id === undefined || typeof threadId !== 'string') {
      writeRpc({ id, error: { code: -32600, message: 'Invalid approval request' } });
      return;
    }
    const session = sessions.get(threadId);
    if (!session?.busy || (params.turnId && session.turnId && params.turnId !== session.turnId)) {
      writeRpc({ id, error: { code: -32600, message: 'Inactive turn' } });
      return;
    }
    try {
      questionFields(method, params);
    } catch (error) {
      writeRpc({ id, error: { code: -32602, message: error.message } });
      return;
    }
    const approval = { id, webId: randomUUID(), method, params, startedAt: Date.now() };
    pendingApprovals.set(approval.webId, approval);
    sendToThread(threadId, clientRequest(approval));
  }

  function resolveApproval(approval, decision) {
    pendingApprovals.delete(approval.webId);
    sendToThread(approval.params.threadId, { type: 'approval-resolved', requestId: approval.webId, decision });
  }

  async function handleApproval(request, response, user) {
    const { requestId, decision, values } = await readJson(request, 256_000);
    const approval = pendingApprovals.get(String(requestId));
    if (!approval) {
      response.writeHead(410, { 'Content-Type': 'application/json; charset=utf-8' });
      response.end(JSON.stringify({ error: '审批请求已失效' }));
      return;
    }
    if (sessions.get(approval.params.threadId)?.ownerId !== user.id) throw new Error('审批请求属于其他账户');
    let result;
    if (approval.method === questionMethod || approval.method === elicitationMethod) {
      result = questionResponse(approval.method, approval.params, decision, values);
    } else if (approval.method === 'item/permissions/requestApproval') {
      if (!['accept', 'decline'].includes(decision)) throw new Error('无效的权限决定');
      result = { permissions: decision === 'accept' ? approval.params.permissions : {}, scope: 'turn' };
    } else {
      const allowed = ['accept', 'acceptForSession', 'decline', 'cancel'];
      if (!allowed.includes(decision)) throw new Error('无效的审批决定');
      const offered = approval.params?.availableDecisions;
      if (Array.isArray(offered) && !offered.includes(decision)) throw new Error('Codex 未提供这个审批选项');
      result = { decision };
    }
    writeRpc({ id: approval.id, result });
    resolveApproval(approval, decision);
    response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    response.end(JSON.stringify({ ok: true }));
  }

  return { approvalRequest, resolveApproval, handleApproval };
}
export { clientRequest, approvalMethods, createApprovals };
