import { clearPreviewCopies } from '../preview.js';
import { $, makeIcon, workspaceView, input, newContent } from './dom.js';
import { session, userStorageKey, navigationBlocked, pendingStarts, pendingSteers, drafts } from './state.js';
import { loadModels, syncWorkspacePreferences, closeModelPicker } from './models.js';
import { flushHistory } from './save-queue.js';
import { closeConversationMenu } from './menus.js';
import { setWelcome } from '../bilu.js';
import { clearWorkspace } from './workspace.js';
import { clearQuestionDrafts } from '../questions.js';

export function installAuth({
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
}) {
  let authMode = 'login';

  function showPassword(visible) {
    $('#auth-password').type = visible ? 'text' : 'password';
    const button = $('#password-visibility');
    button.setAttribute('aria-label', visible ? '隐藏密码' : '显示密码');
    button.replaceChildren(makeIcon(visible ? 'eye-off' : 'eye'));
  }

  $('#password-visibility').addEventListener('click', () => showPassword($('#auth-password').type === 'password'));

  function selectAuthMode(mode) {
    authMode = mode;
    const registering = mode === 'register';
    showPassword(false);
    $('#show-register').hidden = registering;
    $('#show-login').hidden = !registering;
    $('#auth-code-row').hidden = !registering;
    $('#auth-code').required = registering;
    $('#auth-username').placeholder = registering ? '2 至 32 个字符' : '请输入用户名';
    $('#auth-password').autocomplete = registering ? 'new-password' : 'current-password';
    $('#auth-password').placeholder = registering ? '至少 8 位' : '请输入密码';
    $('#auth-heading').textContent = registering ? '创建账户' : '欢迎回来';
    $('#auth-subtitle').textContent = registering ? '使用邀请码加入比鲁' : '登录比鲁，继续你的对话';
    $('#auth-submit span').textContent = registering ? '创建账户' : '登录';
    $('#auth-error').hidden = true;
  }

  async function enterWorkspace(user) {
    session.currentUser = user;
    $('#open-admin').hidden = !user.isAdmin;
    session.activeConversationId =
      new URLSearchParams(location.search).get('conversation') ||
      localStorage.getItem(userStorageKey('activeConversationId'));
    const name = user.name || user.username;
    $('#profile-name').textContent = name;
    $('#greet-name').textContent = name;
    $('#greet-name').title = name;
    $('#sea-profile').textContent = Array.from(name)[0]?.toUpperCase() || 'C';
    $('#profile-avatar').textContent = Array.from(name)[0]?.toUpperCase() || 'C';
    $('#auth-screen').hidden = true;
    $('#app').classList.remove('auth-locked');
    sidebar.updateSidebar();
    navigation.showWorkspacePage(location.pathname === '/workspace', {
      tab: new URLSearchParams(location.search).get('view'),
      updateHistory: false, files: new URLSearchParams(location.search).get('view') === 'files',
    });
    home.start();
    desk.sync();
    quota.startUsagePolling();
    void notifications.refreshReplyStatus();
    if (!session.activeConversationId) composer.restoreDraft();
    await Promise.all([loadModels(), history.loadHistoryPage()]);
    if (!workspaceView.hidden) syncWorkspacePreferences();
  }

  async function initializeAuth() {
    try {
      const response = await fetch('/api/auth/me', { cache: 'no-store' });
      const result = await response.json();
      if (result.user) await enterWorkspace(result.user);
      else $('#auth-screen').hidden = false;
    } catch {
      $('#auth-screen').hidden = false;
      $('#auth-error').textContent = '暂时无法连接，请刷新页面重试。';
      $('#auth-error').hidden = false;
    }
  }

  document
    .querySelectorAll('[data-auth-mode]')
    .forEach((button) => button.addEventListener('click', () => selectAuthMode(button.dataset.authMode)));
  $('#auth-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const submit = $('#auth-submit');
    const error = $('#auth-error');
    error.hidden = true;
    submit.disabled = true;
    submit.setAttribute('aria-busy', 'true');
    $('i', submit).className = 'icon-loader-circle';
    const switchButton = $('.auth-switch:not([hidden]) button');
    switchButton.disabled = true;
    const body = { username: $('#auth-username').value, password: $('#auth-password').value };
    if (authMode === 'register') body.registrationCode = $('#auth-code').value;
    try {
      const response = await fetch(`/api/auth/${authMode}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || '登录失败');
      $('#auth-form').reset();
      await enterWorkspace(result.user);
    } catch (err) {
      error.textContent = err.message;
      error.hidden = false;
    } finally {
      submit.disabled = false;
      submit.removeAttribute('aria-busy');
      $('i', submit).className = 'icon-arrow-right';
      switchButton.disabled = false;
    }
  });
  $('#logout').addEventListener('click', async () => {
    if (navigationBlocked() || !(await flushHistory())) return;
    const response = await fetch('/api/auth/logout', { method: 'POST' }).catch(() => null);
    if (!response?.ok) return;
    viewport.savePosition();
    composer.saveDraft();
    replies.detachReply();

    home.clear();
    desk.clear();
    clearPreviewCopies();
    notifications.clearNotifications();
    quota.stopUsagePolling();
    $('#open-admin').hidden = true;
    sidebar.closeMobileSidebar();
    closeModelPicker();
    closeConversationMenu();
    setWelcome(true);
    $('#chat-title').textContent = '新对话';
    document.title = '比鲁';
    $('#hint').textContent = '';
    $('#archive-transcript').replaceChildren();
    window.history.replaceState(null, '', '/');
    session.currentUser = null;
    session.conversations = [];
    session.activeConversation = null;
    session.activeConversationId = null;
    session.backgroundReplies.clear();
    pendingStarts.clear();
    pendingSteers.clear();

    history.clearHistory();
    clearWorkspace();
    archive.clearArchive();
    composer.inputHistory.reset();
    composer.library.clear();
    clearQuestionDrafts();
    drafts.clear();
    composer.setDraftQuote(null);
    input.value = '';
    input.style.height = 'auto';

    $('#history-action-status').hidden = true;
    session.selectedAttachments = [];
    composer.renderAttachmentList();
    newContent.hidden = true;
    transcript.clearTranscript();
    $('#history').replaceChildren();
    $('#auth-screen').hidden = false;
    $('#app').classList.add('auth-locked');
    $('#auth-form').reset();
    selectAuthMode('login');
  });

  initializeAuth();
}
