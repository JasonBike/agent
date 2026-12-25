import { $, makeIcon } from './dom.js';
import { showHistoryAction } from './menus.js';
import { createSnowfall } from './snowfall.js';

export function installTheme() {
  const select = $('#theme-select');
  const buttons = document.querySelectorAll('.theme-trigger');
  const app = $('#app');
  const christmas = $('#christmas-toggle');
  const pause = $('#snow-toggle');
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  let previous = 'garden';
  let snow;
  let paused = false;

  function updateMotion() {
    const festive = select.value === 'christmas';
    pause.hidden = !festive || reducedMotion.matches;
    const active = festive && !paused && !reducedMotion.matches && !document.hidden
      && app.dataset.page === 'home' && !app.classList.contains('auth-locked');
    if (active) snow ??= createSnowfall($('#snowfall'));
    snow?.(active);
  }

  function setPaused(value) {
    paused = value;
    app.classList.toggle('snow-paused', paused);
    pause.title = pause.ariaLabel = paused ? '播放圣诞动效' : '暂停圣诞动效';
    pause.replaceChildren(makeIcon(paused ? 'play' : 'pause'));
    updateMotion();
  }

  function apply(name) {
    select.value = name;
    if (!select.value) select.value = 'garden';
    const festive = select.value === 'christmas';
    if (!festive) previous = select.value;
    if (festive && !$('#christmas-scene')) {
      // Load the illustrated WebP only when this theme is selected.
      const scene = document.createElement('link');
      scene.id = 'christmas-scene';
      scene.rel = 'stylesheet';
      scene.href = '/styles/christmas-scene.css';
      document.head.append(scene);
    }
    document.documentElement.dataset.theme = select.value;
    christmas.setAttribute('aria-pressed', String(festive));
    christmas.replaceChildren(makeIcon('tree-pine'), festive ? '退出圣诞夜' : '圣诞夜');
    const dark = select.value === 'night' || festive;
    for (const button of buttons) {
      button.title = button.ariaLabel = dark ? '切换到日间' : '切换到夜间';
      button.replaceChildren(makeIcon(dark ? 'sun' : 'moon'));
    }
    updateMotion();
  }

  function store(key, value) {
    try {
      localStorage.setItem(key, value);
    } catch {
      showHistoryAction('已切换，浏览器未能保存偏好。', true);
    }
  }

  function save(name) {
    apply(name);
    store('bilu:theme', select.value);
  }

  try {
    paused = localStorage.getItem('bilu:snow-paused') === 'true';
  } catch { /* Default to system motion preferences. */ }
  setPaused(paused);
  apply(document.documentElement.dataset.theme);
  for (const button of buttons) {
    button.onclick = () => save(['night', 'christmas'].includes(select.value) ? 'garden' : 'night');
  }
  christmas.onclick = () => save(select.value === 'christmas' ? previous : 'christmas');
  pause.onclick = () => {
    setPaused(!paused);
    store('bilu:snow-paused', String(paused));
  };
  select.onchange = () => save(select.value);
  new MutationObserver(updateMotion).observe(app, { attributes: true, attributeFilter: ['data-page', 'class'] });
  document.addEventListener('visibilitychange', updateMotion);
  reducedMotion.addEventListener('change', updateMotion);
  window.addEventListener('storage', (event) => {
    if (event.key === 'bilu:theme' || event.key === null) apply(event.newValue);
    if (event.key === 'bilu:snow-paused' || event.key === null) setPaused(event.newValue === 'true');
  });
}
