// State shared between feature controllers. Timers, request handles and
// view-local data stay with their owning modules.
const session = {
  activeReply: null,
  conversations: [],
  backgroundReplies: new Map(),
  currentUser: null,
  activeConversation: null,
  activeConversationId: null,
  historyLoading: false,
  historyActionPending: false,
  draftQuote: null,
  selectedAttachments: [],
  uploadingCount: 0,
};
const pendingStarts = new Map();
const pendingSteers = new Map();

const drafts = new Map();

function userStorageKey(key) {
  return `codex:${session.currentUser?.id || 'anonymous'}:${key}`;
}

function navigationBlocked() {
  return session.historyActionPending || session.uploadingCount > 0 || session.historyLoading;
}

export { session, userStorageKey, pendingStarts, navigationBlocked, pendingSteers, drafts };
