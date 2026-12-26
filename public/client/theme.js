import { $, makeIcon } from './dom.js';
import { showHistoryAction } from './menus.js';
import { createSnowfall } from './snowfall.js';
import { createCoastWeather } from './weather.js';

const scenes = [
  ['auto', '跟随时间', 'clock'],
  ['dawn', '清晨', 'sunrise'],
  ['garden', '日间', 'sun'],
  ['dusk', '黄昏', 'sunset'],
  ['night', '月夜', 'moon-star'],
  ['classic-day', '海风原画 · 日间', 'image'],
  ['classic-night', '海风原画 · 夜间', 'image'],
  ['christmas', '圣诞 · 雪夜', 'tree-pine'],
  ['mint', '薄荷白', 'leaf'],
];
const skies = [
  ['clear', '晴天', 'cloud-sun'],
  ['rain', '细雨', 'cloud-rain'],
  ['snow', '飘雪', 'snowflake'],
];

// Uses the browser's local clock. This is a visual setting, not a location
// service. No coordinates or third party weather services are involved.
export function timeOfDay(hour) {
  if (hour < 5 || hour >= 19) return 'night';
  if (hour < 8) return 'dawn';
  return hour < 17 ? 'garden' : 'dusk';
}

function scenePicker(id, title, options) {
  const label = document.createElement('label');
  const select = document.createElement('select');
  const caption = document.createElement('span');
  label.className = 'scene-picker';
  select.id = id;
  select.ariaLabel = title;
  for (const [value, name] of options) select.add(new Option(name, value));
  label.append(makeIcon('sun'), caption, makeIcon('chevron-down'), select);
  $('#scene-controls').append(label);
  return {
    select,
    paint(value) {
      const [, name, icon] = options.find(([key]) => key === value);
      select.value = value;
      label.title = title + ' · ' + name;
      caption.textContent = name;
      label.firstElementChild.className = 'icon-' + icon;
    },
  };
}

export function installTheme() {
  const select = $('#theme-select');
  const buttons = document.querySelectorAll('.theme-trigger');
  const app = $('#app');
  const christmas = $('#christmas-toggle');
  const pause = $('#snow-toggle');
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const shortScreen = matchMedia('(max-height: 500px)');
  const clock = scenePicker('scene-time', '场景', scenes);
  const weather = scenePicker('scene-weather', '天气效果', skies);
  select.replaceChildren(...scenes.map(([key, label]) => new Option(label, key)));
  const canvas = document.createElement('canvas');
  canvas.id = 'coast-weather';
  canvas.hidden = true;
  canvas.setAttribute('aria-hidden', 'true');
  app.prepend(canvas);
  let previous = 'garden';
  let paused = false;
  let atmosphere = 'clear';
  let tick;
  let plate;
  let snow, coast;

  function updateMotion() {
    const still = paused || reducedMotion.matches || document.hidden;
    app.toggleAttribute('data-motion-still', still);
    const active = !still && !shortScreen.matches &&
      app.dataset.page === 'home' && !app.classList.contains('auth-locked');
    const flakes = active && app.dataset.weather === 'snow';
    const sky = active && !flakes && app.dataset.scene === 'live';
    if (flakes) snow ??= createSnowfall($('#snowfall'));
    if (sky) coast ??= createCoastWeather(canvas);
    snow?.(flakes, select.value === 'christmas');
    coast?.(sky, app.dataset.phase, app.dataset.weather);
    pause.hidden = reducedMotion.matches;
  }

  function setPaused(value) {
    paused = value;
    app.classList.toggle('snow-paused', paused);
    pause.title = pause.ariaLabel = paused ? '播放动效' : '暂停动效';
    pause.replaceChildren(makeIcon(paused ? 'play' : 'pause'));
    document.dispatchEvent(new Event('bilu-motion'));
    updateMotion();
  }

  function setWeather(value) {
    atmosphere = skies.some(([key]) => key === value) ? value : 'clear';
    const festive = select.value === 'christmas';
    const plain = select.value === 'mint' || select.value.startsWith('classic-');
    app.dataset.weather = festive ? 'snow' : plain ? 'clear' : atmosphere;
    weather.select.parentElement.hidden = festive || plain;
    weather.paint(atmosphere);
    updateMotion();
  }

  function setScene(phase) {
    app.dataset.phase = phase;
    const source = { dawn: 'day', garden: 'day', dusk: 'dusk', night: 'night' }[phase];
    if (!source) {
      plate = null;
      app.dataset.scene = 'still';
      return;
    }
    // Keep the classic illustration as a fallback until the empty stage loads.
    if (plate?.dataset.source === source) return;
    const image = new Image();
    plate = image;
    image.dataset.source = source;
    image.onload = () => {
      if (plate !== image) return;
      app.style.setProperty('--coast', 'url("/coast-' + source + '.webp")');
      app.dataset.scene = 'live';
      updateMotion();
    };
    image.onerror = () => {
      if (plate !== image) return;
      app.dataset.scene = 'still';
      plate = null;
      updateMotion();
    };
    image.src = '/coast-' + source + '.webp';
  }

  function apply(name) {
    clearTimeout(tick);
    select.value = name;
    if (!select.value) select.value = 'garden';
    const festive = select.value === 'christmas';
    if (!festive) previous = select.value;
    if (festive && !$('#christmas-scene')) {
      const scene = document.createElement('link');
      scene.id = 'christmas-scene';
      scene.rel = 'stylesheet';
      scene.href = '/styles/christmas-scene.css';
      document.head.append(scene);
    }
    const phase = select.value === 'auto' ? timeOfDay(new Date().getHours()) : select.value;
    const dark = phase === 'night' || phase === 'classic-night' || festive;
    document.documentElement.dataset.theme = festive || phase === 'mint' ? phase : dark ? 'night' : 'garden';
    clock.paint(select.value);
    setScene(phase);
    setWeather(atmosphere);
    christmas.setAttribute('aria-pressed', String(festive));
    const holidayLabel = festive ? '退出圣诞夜' : '圣诞夜';
    christmas.title = christmas.ariaLabel = holidayLabel;
    christmas.replaceChildren(makeIcon('tree-pine'), holidayLabel);
    for (const button of buttons) {
      button.title = button.ariaLabel = dark ? '切换到日间' : '切换到夜间';
      button.replaceChildren(makeIcon(dark ? 'sun' : 'moon'));
    }
    if (select.value === 'auto' && !document.hidden) {
      const now = new Date();
      const untilNextHour = (60 - now.getMinutes()) * 60000 - now.getSeconds() * 1000 - now.getMilliseconds();
      tick = setTimeout(() => apply('auto'), untilNextHour + 30);
    }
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
    atmosphere = localStorage.getItem('bilu:weather') || 'clear';
  } catch { /* Motion still follows the operating system. */ }
  setPaused(paused);
  apply(document.documentElement.dataset.theme);
  for (const button of buttons) {
    button.onclick = () => {
      if (select.value.startsWith('classic-'))
        save(select.value === 'classic-day' ? 'classic-night' : 'classic-day');
      else save(['night', 'christmas'].includes(document.documentElement.dataset.theme) ? 'garden' : 'night');
    };
  }
  christmas.onclick = () => save(select.value === 'christmas' ? previous : 'christmas');
  pause.onclick = () => {
    setPaused(!paused);
    store('bilu:snow-paused', String(paused));
  };
  select.onchange = () => save(select.value);
  clock.select.onchange = () => save(clock.select.value);
  weather.select.onchange = () => {
    setWeather(weather.select.value);
    store('bilu:weather', atmosphere);
  };
  new MutationObserver(updateMotion).observe(app, { attributes: true, attributeFilter: ['data-page', 'class'] });
  document.addEventListener('visibilitychange', () => {
    if (select.value === 'auto') apply('auto');
    else updateMotion();
  });
  reducedMotion.addEventListener('change', updateMotion);
  shortScreen.addEventListener('change', updateMotion);
  window.addEventListener('storage', (event) => {
    if (event.key === 'bilu:theme' || event.key === null) apply(event.newValue);
    if (event.key === 'bilu:snow-paused' || event.key === null) setPaused(event.newValue === 'true');
    if (event.key === 'bilu:weather' || event.key === null) setWeather(event.newValue);
  });
}
