import { installPlay } from './client/play.js';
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
const app = document.getElementById('app');
const shortScreen = matchMedia('(max-height: 500px)');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
let napTimer;
let helperPose = 'idle';
let backgroundPose = 'idle';
let currentCat;
let backgroundTimer;
let inView = false;
let petTimer;
let playCount = 0;
let nextIdle = 8000;
const play = installPlay({
  helper, kitten, welcome,
  ready: () => canAnimate() && kitten.hasAttribute('data-stage') && app.dataset.page === 'home',
  start() {
    closeBubble();
    clearTimeout(petTimer);
    clearTimeout(napTimer);
    relax();
  },
  done() {
    nextIdle = 6000 + Math.random() * 5000;
    wake();
  },
});

function canAnimate() {
  const visibleCat = helper.parentElement === dock || kitten.hasAttribute('data-stage') ||
    document.documentElement.dataset.theme === 'mint';
  return inView && visibleCat && !document.hidden && !reducedMotion.matches && !app.classList.contains('snow-paused');
}

function busyPose() {
  return currentCat ? helperPose : backgroundPose;
}

// Background jobs can finish while a different thread is on screen. Only the
// helper reacts to those jobs; the foreground avatar stays on its own task.
export function setBackgroundPose(pose) {
  if (backgroundPose === pose) return;
  clearTimeout(backgroundTimer);
  backgroundPose = pose;
  if (pose !== 'idle') play.cancel();
  if (!currentCat && bubble.hidden) wake();
  if (pose === 'happy') {
    backgroundTimer = setTimeout(() => setBackgroundPose('idle'), 2000);
  }
}

const setup = document.getElementById('joke-setup');
const punchline = document.getElementById('joke-punchline');
let jokeRequest;

function closeBubble() {
  if (bubble.hidden) return;
  clearTimeout(petTimer);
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
  } finally {
    if (jokeRequest === request) {
      jokeRequest = null;
      next.disabled = false;
      if (kitten.dataset.pose === 'thinking') wake();
    }
  }
}

export function setWelcome(visible) {
  play.cancel();
  closeBubble();
  home.classList.toggle('hidden', !visible);
  syncPage();
  const parent = visible && !shortScreen.matches ? home : dock;
  if (helper.parentElement !== parent) parent.prepend(helper);
  updateStage();
}

function updateStage() {
  kitten.toggleAttribute('data-stage', helper.parentElement === home && app.dataset.scene === 'live');
  motionChanged();
}
shortScreen.addEventListener('change', () => setWelcome(!home.classList.contains('hidden')));

function freeToPlay() {
  return canAnimate() && app.dataset.page === 'home' && busyPose() === 'idle' &&
    !input.value.trim() && document.getElementById('attachment-row').hidden &&
    document.getElementById('draft-quote').hidden && bubble.hidden;
}

function wake() {
  clearTimeout(napTimer);
  if (play.active || jokeRequest || (!bubble.hidden && !invite.hidden)) return;
  kitten.dataset.pose = busyPose();
  if (kitten.dataset.pose !== 'idle' || !canAnimate()) return;
  if (kitten.hasAttribute('data-stage')) {
    if (freeToPlay()) {
      idleStep('solo', nextIdle);
      nextIdle = 8000;
    } else idleStep('yawn', 22000);
  } else {
    napTimer = setTimeout(() => { kitten.dataset.pose = 'sleeping'; }, 20000);
  }
}

// A single cancellable timer owns the idle routine. Interactions, approvals and
// task transitions take priority, including while Bilu is dozing.
function idleStep(pose, delay) {
  clearTimeout(napTimer);
  napTimer = setTimeout(() => {
    if (!canAnimate() || busyPose() !== 'idle' || !bubble.hidden) return;
    if (pose === 'solo') {
      if (!freeToPlay() || play.active) return;
      // Let a play session end naturally with a nap. Never trigger the
      // feeding, joke or message controls on the user's behalf.
      if (playCount >= 3) {
        playCount = 0;
        pose = 'yawn';
      } else {
        playCount++;
        if (playCount !== 2 && play.solo()) return;
        pose = 'chase';
      }
    }
    kitten.dataset.pose = pose;
    if (pose === 'chase') idleStep('idle', 4300);
    if (pose === 'idle') idleStep('solo', 6500 + Math.random() * 5000);
    if (pose === 'yawn') idleStep('sleeping', 2100);
    if (pose === 'sleeping') idleStep('stretch', 16000);
    if (pose === 'stretch' || pose === 'pet') napTimer = setTimeout(wake, 1650);
  }, delay);
}

let moveFrame;
let facingTimer;
let stroked = 0;
let lastHeadX;
let petGesture = false;
function relax() {
  clearTimeout(facingTimer);
  cancelAnimationFrame(moveFrame);
  moveFrame = null;
  kitten.removeAttribute('data-looking');
  for (const name of ['--x', '--y', '--lean', '--turn']) kitten.style.removeProperty(name);
}

function lookAt(x, y) {
  moveFrame = null;
  if (play.active || !canAnimate() || !bubble.hidden || busyPose() !== 'idle') return;
  const box = welcome.getBoundingClientRect();
  if (!box.width || !box.height) return;
  const dx = (x - box.left) / box.width - .5;
  const dy = (y - box.top) / box.height - .43;
  const distance = Math.hypot(dx, dy);
  if (distance > 1.55) return relax();
  if (kitten.dataset.pose === 'sleeping' && distance < .66) idleStep('stretch', 0);
  if (kitten.dataset.pose !== 'idle') return;
  const scale = 1 / Math.max(.6, distance);
  kitten.style.setProperty('--x', dx * scale * 9 + 'px');
  kitten.style.setProperty('--y', dy * scale * 8 + 'px');
  kitten.style.setProperty('--lean', dx * scale * 12 + 'px');
  kitten.style.setProperty('--turn', dx * scale * 8 + 'deg');
  kitten.setAttribute('data-looking', '');
  clearTimeout(facingTimer);
  facingTimer = setTimeout(relax, 1800);
}
window.addEventListener('pointermove', event => {
  if (!canAnimate() || !bubble.hidden || busyPose() !== 'idle') return;
  if (!moveFrame) moveFrame = requestAnimationFrame(() => lookAt(event.clientX, event.clientY));
}, { passive: true });
welcome.addEventListener('pointerdown', event => {
  if (play.active) { play.cancel(); wake(); }
  lastHeadX = event.clientX;
  stroked = 0;
  petGesture = false;
});
welcome.addEventListener('pointermove', event => {
  if (play.automatic && event.pointerType !== 'touch') { play.cancel(); wake(); }
  if (play.active || !canAnimate() || !bubble.hidden || busyPose() !== 'idle' || kitten.dataset.pose === 'pet') return;
  const bounds = welcome.getBoundingClientRect();
  const dx = event.clientX - (lastHeadX ?? event.clientX);
  lastHeadX = event.clientX;
  if (event.clientY - bounds.top < bounds.height * .47) {
    stroked += Math.abs(dx);
    if (stroked > bounds.width * .26) {
      stroked = 0;
      petGesture = Boolean(event.buttons);
      idleStep('pet', 0);
      return;
    }
  }
  if (kitten.dataset.pose !== 'sleeping' && kitten.dataset.pose !== 'stretch') wake();
}, { passive: true });
welcome.addEventListener('pointerleave', () => {
  stroked = 0;
  lastHeadX = undefined;
});
const draftObserver = new MutationObserver(() => {
  if (play.automatic && !freeToPlay()) play.cancel();
  wake();
});
for (const id of ['attachment-row','draft-quote'])
  draftObserver.observe(document.getElementById(id), { attributes: true, attributeFilter: ['hidden'] });

input.addEventListener('input', () => {
  play.cancel();
  closeBubble();
  if (welcome.offsetWidth) wake();
});
welcome.addEventListener('click', event => {
  // A swipe over the ears is a pet. A separate click still opens the joke.
  if (petGesture && event.detail) {
    petGesture = false;
    return;
  }
  if (event.detail && canAnimate() && kitten.hasAttribute('data-stage') && bubble.hidden) {
    const box = welcome.getBoundingClientRect();
    const x = (event.clientX - box.left) / box.width;
    const y = (event.clientY - box.top) / box.height;
    if (y > .69 && y < .95 && Math.abs(x - .5) > .1 && Math.abs(x - .5) < .42) {
      play.highFive(x < .5);
      return;
    }
  }
  play.cancel();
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
function motionChanged() {
  if (!canAnimate() || !kitten.hasAttribute('data-stage') || app.dataset.page !== 'home') { play.cancel(); relax(); }
  wake();
}
document.addEventListener('visibilitychange', motionChanged);
app.addEventListener('pagechange', motionChanged);
document.addEventListener('bilu-motion', motionChanged);
reducedMotion.addEventListener('change', motionChanged);
new MutationObserver(updateStage).observe(app, { attributes: true, attributeFilter: ['data-scene'] });
new IntersectionObserver(([entry]) => {
  inView = entry.isIntersecting;
  if (!inView) {
    closeBubble();
    clearTimeout(petTimer);
  }
  motionChanged();
}).observe(welcome);

// Mirror the current activity in the sidebar when a long reply scrolls past its avatar.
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
  if (pose === 'typing' && !view.writing && view.currentStep) {
    if (view.currentStep.querySelector('.icon-globe, .icon-file-search')) pose = 'searching';
    else if (view.currentStep.querySelector('.icon-file-text, .icon-folder-open')) pose = 'thinking';
  }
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
    const fallback = cat.querySelector('img');
    if (fallback) cat.replaceWith(fallback);
  }
  if (pose === 'happy') setTimeout(settle, 1600);
  else settle();
  view.cat = null;
}
