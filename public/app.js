import { navigationBlocked } from './client/state.js';
import { createDesk } from './client/desk.js';
import { installTheme } from './client/theme.js';
import { createQuota } from './client/quota.js';
import { createNotifications } from './client/notifications.js';
import { createViewport } from './client/viewport.js';
import { createControls } from './client/controls.js';
import { createComposer } from './client/composer.js';
import { createHome } from './client/home.js';
import { createHistory } from './client/history.js';
import { createConversationActions } from './client/conversation-actions.js';
import { createArchive } from './client/archive.js';
import { createSidebar } from './client/sidebar.js';
import { createMessageView } from './client/message-view.js';
import { createProgress } from './client/progress.js';
import { createPlayback } from './client/playback.js';
import { createApprovalView } from './client/approval-view.js';
import { createReplyActions } from './client/reply-actions.js';
import { createStream } from './client/stream.js';
import { createTranscript } from './client/transcript.js';
import { createReplies } from './client/replies.js';
import { createNavigation } from './client/navigation.js';
import { installAuth } from './client/auth.js';

// UI gestures can target a controller created later. These callbacks are
// invoked only after the application has mounted, never during construction.
const commands = {
  showWorkspacePage: (...args) => navigation.showWorkspacePage(...args),
  openConversation: (...args) => navigation.openConversation(...args),
  send: (...args) => replies.send(...args),
  openArchivedConversation: (...args) => archive.openArchivedConversation(...args),
  manageHistory: (...args) => conversationActions.manageHistory(...args),
  openConversationMenu: (...args) => conversationActions.openConversationMenu(...args),
  reset: (...args) => navigation.reset(...args),
  renderHistory: () => history.renderHistory(),
  updateNotes: () => home.update(),
  updateTasks: (finished) => desk.update(finished),
  useSkill(skill) {
    if (navigationBlocked()) return;
    navigation.reset({ focus: false, emptyChat: true });
    composer.skillPicker.select(skill);
    document.querySelector('#input').focus({ preventScroll: true });
  },
  openSkillDraft(conversationId) {
    navigation.showWorkspacePage(true, { tab: 'skills' });
    desk.skillFromConversation(conversationId);
  },
  openDesk: (tab) => navigation.showWorkspacePage(true, { tab, focus: true }),
  loadArchivePage: (...args) => archive.loadArchivePage(...args),
  startBranch: (...args) => replyActions.startBranch(...args),
  rewriteQuestion: (...args) => replyActions.rewriteQuestion(...args),
};

installTheme();
const quota = createQuota({ commands });
const notifications = createNotifications({ commands });
const desk = createDesk(commands, notifications);
const viewport = createViewport({ notifications });
const controls = createControls({ notifications });
const composer = createComposer({ commands, controls });
const home = createHome({ commands, notifications });
const history = createHistory({ commands, notifications, home });
const conversationActions = createConversationActions({ controls, commands, notifications, composer, history });
const archive = createArchive({ history, composer });
const sidebar = createSidebar({ commands });
const messageView = createMessageView({ composer, commands, viewport });
const progress = createProgress({ viewport });
const playback = createPlayback({ viewport, progress });
const approvalView = createApprovalView({ controls, progress, viewport });
const replyActions = createReplyActions({ composer, commands, history, progress, controls });
const stream = createStream({ progress, messageView, viewport, approvalView, playback, controls });
const transcript = createTranscript({ viewport, messageView, progress, replyActions });
const replies = createReplies({
  notifications,
  composer,
  messageView,
  history,
  progress,
  viewport,
  stream,
  controls,
  replyActions,
  playback,
  transcript,
  commands,
});
const navigation = createNavigation({
  desk,
  composer,
  sidebar,
  viewport,
  controls,
  transcript,
  history,
  archive,
  notifications,
  replies,
});
installAuth({
  desk,
  home,
  composer,
  sidebar,
  navigation,
  quota,
  notifications,
  history,
  viewport,
  replies,
  archive,
  transcript,
});
