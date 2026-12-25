import { $, makeIcon } from './dom.js';
import { showHistoryAction } from './menus.js';

export function installTheme() {
  const select = $('#theme-select');
  const buttons = document.querySelectorAll('.theme-trigger');

  function apply(name) {
    select.value = name;
    if (!select.value) select.value = 'garden';
    document.documentElement.dataset.theme = select.value;
    const dark = select.value === 'night';
    for (const button of buttons) {
      button.title = button.ariaLabel = dark ? '切换到日间' : '切换到夜间';
      button.replaceChildren(makeIcon(dark ? 'sun' : 'moon'));
    }
  }

  function save(name) {
    apply(name);
    try {
      localStorage.setItem('bilu:theme', select.value);
    } catch {
      showHistoryAction('皮肤已切换，浏览器未能保存偏好。', true);
    }
  }

  apply(document.documentElement.dataset.theme);
  for (const button of buttons) {
    button.onclick = () => save(select.value === 'night' ? 'garden' : 'night');
  }
  select.onchange = () => save(select.value);
  window.addEventListener('storage', (event) => {
    if (event.key === 'bilu:theme' || event.key === null) apply(event.newValue);
  });
}
