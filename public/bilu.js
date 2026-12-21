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
let petTimer;
let inviteTimer;
let dismissTimer;
let invited = false;

// Keep the little interlude independent of the conversation, drafts and model.
const jokes = [
  ['我写了一份减肥计划。', '第一步，先把家里的零食消灭掉。'],
  ['我通过了人机验证。', '它只问我是不是机器人，又没问我是不是猫。'],
  ['今天抓到一只没尾巴的老鼠。', '你说那叫无线鼠标。'],
  ['你花了半小时给我装猫窝。', '我也没闲着，已经在包装箱里住了半小时。'],
  ['你问我，凌晨四点跑酷有必要吗？', '当然，要不然白天怎么睡得着？'],
  ['医生说我缺乏运动。', '你每天翻身都带着我一起翻，怎么能不算呢？'],
  ['你说工作时别来打扰你。', '所以我没叫，只是把脸放在了你的摄像头前。'],
  ['今天我学会了一个快捷键。', '按一下你的鼻子，就能打开罐头。'],
  ['你问我为什么一直盯着空碗。', '我在等它刷新。'],
  ['你说我身上全是毛，不能上床。', '我检查过了，你的床上也全是毛。'],
  ['你给我买了自动喂食器。', '现在我每天早上叫醒你，一起看它出粮。'],
  ['你问我为什么把杯子推下桌。', '我每天都得确认一下，重力还在不在。'],
];
let remaining = [];
let lastJoke;

function markInvited() {
  invited = true;
  clearTimeout(inviteTimer);
  try { sessionStorage.setItem('bilu:invited', '1'); } catch { /* In-memory fallback. */ }
}

function closeBubble() {
  if (bubble.hidden) return;
  clearTimeout(dismissTimer);
  bubble.hidden = true;
  welcome.setAttribute('aria-expanded', 'false');
  if (kitten.dataset.pose === 'inviting') wake();
}

function dismissInvitation() {
  if (helper.matches(':hover, :focus-within')) {
    dismissTimer = setTimeout(dismissInvitation, 3000);
  } else closeBubble();
}

function showBubble(asking) {
  markInvited();
  clearTimeout(dismissTimer);
  clearTimeout(napTimer);
  invite.hidden = !asking;
  story.hidden = asking;
  bubble.hidden = false;
  welcome.setAttribute('aria-expanded', 'true');
  kitten.dataset.pose = asking ? 'inviting' : 'happy';
  if (asking) dismissTimer = setTimeout(dismissInvitation, 14000);
}

function tellJoke() {
  const fromInvite = document.activeElement === invite;
  if (!remaining.length) remaining = [...jokes];
  let index = Math.floor(Math.random() * remaining.length);
  if (remaining[index] === lastJoke) index = (index + 1) % remaining.length;
  [lastJoke] = remaining.splice(index, 1);
  showBubble(false);
  document.getElementById('joke-setup').textContent = lastJoke[0];
  document.getElementById('joke-punchline').textContent = lastJoke[1];
  if (!reducedMotion.matches) {
    story.firstElementChild.animate([{ opacity: 0.4, transform: 'translateY(3px)' }, { opacity: 1, transform: 'none' }], 170);
  }
  clearTimeout(petTimer);
  petTimer = setTimeout(wake, 1400);
  if (fromInvite) next.focus({ preventScroll: true });
}

function maybeInvite() {
  if (invited || !bubble.hidden || !welcome.offsetWidth || document.hidden) return;
  const occupied = document.querySelector(
    'dialog[open], .approval-card, #usage-details[open], #model-popover:not([hidden]), #question-panel:not([inert]), ' +
    '.sidebar.open, #stop:not(.hidden), #attachment-row:not([hidden]), #new-content:not([hidden])'
  );
  if (shortScreen.matches || input.value || occupied) {
    inviteTimer = setTimeout(maybeInvite, 10000);
    return;
  }
  showBubble(true);
}

export function setWelcome(visible) {
  closeBubble();
  home.classList.toggle('hidden', !visible);
  const parent = visible && !shortScreen.matches ? home : dock;
  if (helper.parentElement !== parent) parent.prepend(helper);
}
shortScreen.addEventListener('change', () => setWelcome(!home.classList.contains('hidden')));

document.addEventListener('visibilitychange', () => {
  clearTimeout(inviteTimer);
  if (!document.hidden && !invited) inviteTimer = setTimeout(maybeInvite, 3500);
});

function wake() {
  clearTimeout(napTimer);
  if (!bubble.hidden && !invite.hidden) return;
  kitten.dataset.pose = 'idle';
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
for (const button of [welcome, invite, next]) button.addEventListener('click', tellJoke);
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
try { invited = sessionStorage.getItem('bilu:invited') === '1'; } catch { /* Storage disabled. */ }
setWelcome(!home.classList.contains('hidden'));
new IntersectionObserver(([entry]) => {
  clearTimeout(inviteTimer);
  if (entry.isIntersecting) {
    wake();
    if (!invited) inviteTimer = setTimeout(maybeInvite, 3500);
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
  if (pose !== 'happy' && pose !== 'idle') return;

  function settle() {
    if (currentCat === cat) {
      brand.dataset.pose = 'idle';
      currentCat = null;
    }
    cat.replaceWith(cat.querySelector('img'));
  }
  if (pose === 'happy') setTimeout(settle, 1600);
  else settle();
  view.cat = null;
}
