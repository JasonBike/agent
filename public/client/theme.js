import { $ } from './dom.js';
import { showHistoryAction } from './menus.js';

export function installTheme() {
  const themeDialog = $('#theme-dialog');
  const themeOptions = Array.from(themeDialog.querySelectorAll('[data-skin]'));

  function applyTheme(name) {
    const selected = themeOptions.find((option) => option.dataset.skin === name) || themeOptions[0];
    document.documentElement.dataset.theme = selected.dataset.skin;
    $('#theme-name').textContent = $('.theme-label', selected).textContent;
    for (const option of themeOptions) option.setAttribute('aria-pressed', String(option === selected));
  }

  applyTheme(document.documentElement.dataset.theme);
  for (const trigger of document.querySelectorAll('.theme-trigger')) {
    trigger.addEventListener('click', () => {
      themeDialog.showModal();
      $('[aria-pressed="true"]', themeDialog).focus();
    });
  }
  for (const option of themeOptions) {
    option.addEventListener('click', () => {
      applyTheme(option.dataset.skin);
      themeDialog.close();
      try {
        localStorage.setItem('bilu:theme', option.dataset.skin);
      } catch {
        showHistoryAction('皮肤已切换，浏览器未能保存偏好。', true);
      }
    });
  }
  $('#close-theme').addEventListener('click', () => themeDialog.close());
  themeDialog.addEventListener('click', (event) => {
    if (event.target !== themeDialog) return;
    const bounds = themeDialog.getBoundingClientRect();
    if (
      event.clientX < bounds.left ||
      event.clientX > bounds.right ||
      event.clientY < bounds.top ||
      event.clientY > bounds.bottom
    )
      themeDialog.close();
  });
  window.addEventListener('storage', (event) => {
    if (event.key === 'bilu:theme' || event.key === null) applyTheme(event.newValue);
  });
}
