import { syncPage } from './client/dom.js';
// One illustration for the welcome screen, sidebar, and only the live reply.
// Shadow roots keep the SVG's gradients, clips and animations local to each cat.
const artwork = fetch('/bilu.svg')
  .then(async response => {
    if (!response.ok) throw new Error('头像加载失败');
    const svg = new DOMParser().parseFromString(await response.text(), 'image/svg+xml').documentElement;
    if (svg.localName !== 'svg') throw new Error('头像格式错误');
    return svg;
  })
  .catch(() => null); // Keep the static image if the animation is unavailable.

customElements.define('bilu-cat', class extends HTMLElement {
  async connectedCallback() {
    const svg = await artwork;
    if (!svg || !this.isConnected || this.shadowRoot) return;
    this.attachShadow({ mode: 'open' }).append(document.importNode(svg, true));
  }
});

const welcome = document.querySelector('.welcome-mascot');
const kitten = welcome.querySelector('bilu-cat');
const brand = document.querySelector('.sidebar bilu-cat');
const helper = document.getElementById('bilu-helper');
const bubble = document.getElementById('helper-bubble');
const invite = document.getElementById('helper-invite');
const story = document.getElementById('helper-story');
const next = document.getElementById('helper-next');
const input = document.getElementById('input');
const home = document.getElementById('welcome');
const dock = document.getElementById('helper-dock');
const shortScreen = matchMedia('(max-height: 500px)');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
let napTimer;
let helperPose = 'idle';
let petTimer;

const setup = document.getElementById('joke-setup');
const punchline = document.getElementById('joke-punchline');
let jokeRequest;

function closeBubble() {
  if (bubble.hidden) return;
  jokeRequest?.abort();
  jokeRequest = null;
  bubble.hidden = true;
  welcome.setAttribute('aria-expanded', 'false');
  wake();
}

function showBubble(asking) {
  clearTimeout(napTimer);
  invite.hidden = !asking;
  story.hidden = asking;
  bubble.hidden = false;
  welcome.setAttribute('aria-expanded', 'true');
  kitten.dataset.pose = asking ? 'inviting' : 'thinking';
}

async function tellJoke() {
  if (jokeRequest) return;
  const request = new AbortController();
  jokeRequest = request;
  clearTimeout(petTimer);
  const fromInvite = document.activeElement === invite;
  showBubble(false);
  setup.textContent = '比鲁正在想冷笑话…';
  punchline.textContent = '';
  next.disabled = true;
  next.querySelector('span').textContent = '生成中';
  if (fromInvite) welcome.focus({ preventScroll: true });
  try {
    const response = await fetch('/api/jokes', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: document.getElementById('model-select').value }),
      signal: request.signal,
    });
    const result = await response.json();
    if (request.signal.aborted) return;
    if (!response.ok) throw new Error(result.error || '这次没想出来。');
    setup.textContent = result.setup;
    punchline.textContent = result.punchline;
    next.querySelector('span').textContent = '再讲一个';
    kitten.dataset.pose = 'happy';
    petTimer = setTimeout(wake, 1400);
    if (!reducedMotion.matches) {
      story.firstElementChild.animate([{ opacity: 0.4, transform: 'translateY(3px)' }, { opacity: 1, transform: 'none' }], 170);
    }
  } catch (error) {
    if (request.signal.aborted) return;
    setup.textContent = error instanceof TypeError || error instanceof SyntaxError ? '暂时连不上，稍后再试。' : error.message;
    next.querySelector('span').textContent = '再试一次';
    wake();
  } finally {
    if (jokeRequest === request) {
      jokeRequest = null;
      next.disabled = false;
    }
  }
}

export function setWelcome(visible) {
  closeBubble();
  home.classList.toggle('hidden', !visible);
  syncPage();
  const parent = visible && !shortScreen.matches ? home : dock;
  if (helper.parentElement !== parent) parent.prepend(helper);
}
shortScreen.addEventListener('change', () => setWelcome(!home.classList.contains('hidden')));

function wake() {
  clearTimeout(napTimer);
  if (jokeRequest || (!bubble.hidden && !invite.hidden)) return;
  kitten.dataset.pose = helperPose;
  if (helperPose !== 'idle') return;
  napTimer = setTimeout(() => { kitten.dataset.pose = 'sleeping'; }, 20000);
}

welcome.addEventListener('pointermove', event => {
  if (reducedMotion.matches) return;
  const box = welcome.getBoundingClientRect();
  kitten.style.setProperty('--x', ((event.clientX - box.left) / box.width - 0.5) * 16 + 'px');
  kitten.style.setProperty('--y', ((event.clientY - box.top) / box.height - 0.5) * 14 + 'px');
  if (kitten.dataset.pose !== 'happy') wake();
});
welcome.addEventListener('pointerleave', () => {
  kitten.style.removeProperty('--x');
  kitten.style.removeProperty('--y');
});
input.addEventListener('input', () => {
  closeBubble();
  if (welcome.offsetWidth) wake();
});
welcome.addEventListener('click', () => {
  if (bubble.hidden) showBubble(true);
  if (jokeRequest) return;
  clearTimeout(petTimer);
  kitten.dataset.pose = 'happy';
  petTimer = setTimeout(() => {
    if (!bubble.hidden && !invite.hidden) kitten.dataset.pose = 'inviting';
    else wake();
  }, 1400);
});
for (const button of [invite, next]) button.addEventListener('click', tellJoke);
document.getElementById('helper-close').addEventListener('click', () => {
  closeBubble();
  welcome.focus({ preventScroll: true });
});
document.addEventListener('click', event => {
  if (!bubble.hidden && !helper.contains(event.target)) closeBubble();
});
document.addEventListener('keydown', event => {
  if (bubble.hidden || event.key !== 'Escape' || event.isComposing) return;
  event.preventDefault();
  if (bubble.contains(document.activeElement)) welcome.focus({ preventScroll: true });
  closeBubble();
});
setWelcome(!home.classList.contains('hidden'));
new IntersectionObserver(([entry]) => {
  if (entry.isIntersecting) {
    wake();
  } else {
    closeBubble();
    clearTimeout(napTimer);
    clearTimeout(petTimer);
  }
}).observe(welcome);

// Mirror the current activity in the sidebar when a long reply scrolls past its avatar.
let currentCat;
export function startReplyCat(row) {
  const avatar = row.querySelector('.message-heading img');
  const cat = document.createElement('bilu-cat');
  cat.setAttribute('aria-hidden', 'true');
  avatar.replaceWith(cat);
  cat.append(avatar);
  currentCat = cat;
  return cat;
}

export function setCatPose(view, pose) {
  const cat = view.cat;
  if (!cat) return;
  if (cat.dataset.pose !== pose) cat.dataset.pose = pose;
  if (brand.dataset.pose !== pose) brand.dataset.pose = pose;
  if (currentCat === cat && helperPose !== pose) {
    helperPose = pose;
    if (bubble.hidden) wake();
  }
  if (pose !== 'happy' && pose !== 'idle') return;

  function settle() {
    if (currentCat === cat) {
      brand.dataset.pose = 'idle';
      helperPose = 'idle';
      if (bubble.hidden) wake();
      currentCat = null;
    }
    cat.replaceWith(cat.querySelector('img'));
  }
  if (pose === 'happy') setTimeout(settle, 1600);
  else settle();
  view.cat = null;
}
