import { compactLayout, sidebar, $ } from './dom.js';
import { closeConversationMenu } from './menus.js';
import { closeModelPicker } from './models.js';
import { session } from './state.js';

export function createSidebar({ commands: { reset } }) {
  let sidebarCollapsed = localStorage.getItem('yunjian:sidebar') === 'collapsed';

  function updateSidebar(mobileOpen = false) {
    const mobile = compactLayout.matches;
    const expanded = mobile ? mobileOpen : !sidebarCollapsed;
    sidebar.inert = !expanded;
    sidebar.classList.toggle('open', mobile && mobileOpen);
    $('#app').classList.toggle('collapsed', !mobile && sidebarCollapsed);
    $('#open-sidebar').hidden = expanded;
    $('.sidebar-scrim').hidden = !(mobile && mobileOpen);
    $('.main').inert = mobile && mobileOpen;
    closeConversationMenu();
    closeModelPicker();
  }

  function closeMobileSidebar() {
    if (sidebar.classList.contains('open')) updateSidebar();
  }

  function toggleSidebar(expanded) {
    if (!compactLayout.matches) {
      sidebarCollapsed = !expanded;
      localStorage.setItem('yunjian:sidebar', expanded ? 'expanded' : 'collapsed');
    }
    updateSidebar(expanded);
    $(expanded ? '#close-sidebar' : '#open-sidebar').focus();
  }

  compactLayout.addEventListener('change', () => updateSidebar());
  $('#open-sidebar').addEventListener('click', () => toggleSidebar(true));
  $('#close-sidebar').addEventListener('click', () => toggleSidebar(false));
  $('.sidebar-scrim').addEventListener('click', () => toggleSidebar(false));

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
