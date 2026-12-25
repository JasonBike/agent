import { compactLayout, sidebar, $, syncPage } from './dom.js';
import { closeConversationMenu } from './menus.js';
import { closeModelPicker } from './models.js';
import { session } from './state.js';

export function createSidebar({ commands: { reset } }) {
  let sidebarCollapsed = localStorage.getItem('yunjian:sidebar') !== 'expanded';

  function updateSidebar(mobileOpen = false) {
    const mobile = compactLayout.matches;
    const expanded = mobileOpen || (!mobile && !sidebarCollapsed);
    sidebar.inert = !expanded;
    const back = $('#close-sidebar');
    back.title = back.ariaLabel = mobileOpen ? '返回' : '收起侧栏';
    $('i', back).className = mobileOpen ? 'icon-arrow-left' : 'icon-panel-left-close';
    sidebar.classList.toggle('open', mobileOpen);
    syncPage();
    $('#app').classList.toggle('collapsed', !mobile && sidebarCollapsed);
    $('#open-sidebar').hidden = expanded;
    $('.main').inert = mobileOpen;
    closeConversationMenu();
    closeModelPicker();
  }

  function closeMobileSidebar() {
    if (sidebar.classList.contains('open')) updateSidebar();
  }

  function toggleSidebar(expanded) {
    if (!compactLayout.matches && $('#app').dataset.page === 'chat' && $('#preview').hidden) {
      sidebarCollapsed = !expanded;
      localStorage.setItem('yunjian:sidebar', expanded ? 'expanded' : 'collapsed');
    }
    updateSidebar(expanded && (compactLayout.matches || $('#app').dataset.page !== 'chat' || !$('#preview').hidden));
    const target = $(expanded ? '#close-sidebar' : '#open-sidebar');
    (target.offsetWidth ? target : $('#sea-talk')).focus();
  }

  compactLayout.addEventListener('change', () => updateSidebar());
  $('#open-sidebar').addEventListener('click', () => toggleSidebar(true));
  $('#close-sidebar').addEventListener('click', () => toggleSidebar(false));
  $('#sea-talk').addEventListener('click', () => {
    if (sidebar.classList.contains('open')) toggleSidebar(false);
    else if (compactLayout.matches || $('#app').dataset.page !== 'chat' || !$('#preview').hidden) {
      updateSidebar(true);
      if (!compactLayout.matches) $('#history-search').focus();
    } else toggleSidebar(!sidebarCollapsed);
  });

  document.addEventListener('keydown', (event) => {
    if (!session.currentUser || event.defaultPrevented || event.isComposing || $('dialog[open]')) return;
    if (event.key === 'Escape') {
      if (!accountMenu.hidden) {
        accountMenu.hidden = true;
        accountButton.setAttribute('aria-expanded', 'false');
        accountButton.focus();
      } else if ($('#usage-details').open) {
        $('#usage-details').open = false;
        $('.usage-summary').focus();
      } else if (sidebar.classList.contains('open') && !$('#history-search:focus')?.value) toggleSidebar(false);
      return;
    }
    if (!(event.metaKey || event.ctrlKey)) return;
    const key = event.key.toLowerCase();
    if (key === 'k') {
      event.preventDefault();
      reset();
    }
    if (key === 'f' && event.shiftKey) {
      event.preventDefault();
      toggleSidebar(true);
      $('#history-search').select();
    }
  });

  const accountButton = $('#account-menu-button');
  const accountMenu = $('#account-menu');
  accountButton.addEventListener('click', () => {
    const open = accountMenu.hidden;
    accountMenu.hidden = !open;
    accountButton.setAttribute('aria-expanded', String(open));
  });
  document.addEventListener('click', (event) => {
    if (!event.target.closest('.account-menu-wrap')) {
      accountMenu.hidden = true;
      accountButton.setAttribute('aria-expanded', 'false');
    }
  });

  return { closeMobileSidebar, updateSidebar };
}
