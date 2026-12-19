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
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
let napTimer;
let petTimer;

function wake() {
  clearTimeout(napTimer);
  if (kitten.dataset.pose !== 'happy') kitten.dataset.pose = 'idle';
  napTimer = setTimeout(() => { kitten.dataset.pose = 'sleeping'; }, 20000);
}

welcome.addEventListener('pointermove', event => {
  if (reducedMotion.matches) return;
  const box = welcome.getBoundingClientRect();
  kitten.style.setProperty('--x', ((event.clientX - box.left) / box.width - 0.5) * 16 + 'px');
  kitten.style.setProperty('--y', ((event.clientY - box.top) / box.height - 0.5) * 14 + 'px');
  wake();
});
welcome.addEventListener('pointerleave', () => {
  kitten.style.removeProperty('--x');
  kitten.style.removeProperty('--y');
});
document.getElementById('input').addEventListener('input', () => {
  if (welcome.offsetWidth) wake();
});
welcome.addEventListener('click', () => {
  clearTimeout(petTimer);
  wake();
  kitten.dataset.pose = 'happy';
  petTimer = setTimeout(() => { kitten.dataset.pose = 'idle'; }, 1400);
});
new IntersectionObserver(([entry]) => {
  if (entry.isIntersecting) wake();
  else clearTimeout(napTimer);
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
