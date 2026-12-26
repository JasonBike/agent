// The toys live in the local coordinate system of the hero cat. No network
// calls, document overlays or simulated clicks on the chat composer.
const icons = {
  fish: `<path fill="#72d3df" d="M12 17Q23 4 36 19Q23 34 12 21L4 27V11Z"/>
    <path d="M24 12Q21 19 24 26M15 18l4-3m-4 7 4-3" fill="none"/>
    <path d="M17 13L19 8Q25 8 28 12" fill="#39b5c9"/><circle cx="29" cy="18" r="1.6" fill="#1b5166"/>`,
  wand: `<path d="M7 33Q11 22 18 16" stroke="#a5673c" stroke-width="4"/>
    <path d="M14 21Q10 4 33 4Q34 11 30 15L26 15L27 18Q20 23 14 21Z" fill="#e88ab6"/>
    <path d="M15 21L29 8" fill="none"/><circle cx="13" cy="23" r="3.8" fill="#ffcc57"/>
    <path stroke="#e5972c" d="M6 7v7m-3-4h6M32 24v6m-3-3h6"/>`,
  yarn: `<path stroke="#bd553f" d="M20 32Q26 37 33 30Q36 27 38 31" fill="none"/>
    <circle cx="18" cy="19" r="14" fill="#ff9274"/>
    <path d="M5 15Q16 18 19 32M8 10Q19 15 23 31M12 7Q20 10 24 19M31 13Q26 13 21 16M32 18Q26 18 23 21M30 24Q26 23 23 25M6 25Q9 22 13 22M9 29Q13 26 16 26" fill="none"/>`,
  paw: `<path fill="#ffbc5f" d="M5 23C-1 17 3 10 8 12C6 3 14 2 16 7C18 0 26 2 26 8C32 4 38 12 33 18C39 27 30 36 21 36C12 36 8 32 5 23Z"/>
    <g fill="#ff8e90" stroke="#a55043" stroke-width="1.15">
    <path d="M12 25Q13 19 20 18C27 17 32 28 26 30Q21 27 16 30Q12 30 12 25Z"/>
    <ellipse cx="9" cy="17" rx="2.7" ry="3.6"/><ellipse cx="14" cy="11" rx="2.7" ry="3.6"/>
    <ellipse cx="22" cy="10" rx="2.7" ry="3.6"/><ellipse cx="29" cy="14" rx="2.7" ry="3.6"/></g>`,
};
function drawing(type) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 40 40');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('stroke', { fish: '#245976', wand: '#913b69', yarn: '#a74538', paw: '#85482c' }[type]);
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-width', '1.9');
  svg.innerHTML = icons[type];
  return svg;
}

export function installPlay({ helper, kitten, welcome, ready, start, done }) {
  const tray = document.createElement('div');
  tray.className = 'toy-tray';
  tray.setAttribute('role', 'group');
  tray.ariaLabel = '陪比鲁玩，点一下或拖动玩具';
  const stage = document.createElement('div');
  stage.className = 'toy-stage';
  stage.ariaHidden = 'true';
  const message = document.createElement('span');
  message.className = 'toy-reaction';
  message.setAttribute('role', 'status');
  helper.append(tray, stage, message);

  let game, frame, pointer;
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  function point(x, y) {
    const box = game.box;
    return { x: (x - box.left) / box.width, y: (y - box.top) / box.height };
  }
  function cancel() {
    cancelAnimationFrame(frame);
    if (pointer && pointer.button.hasPointerCapture(pointer.id)) pointer.button.releasePointerCapture(pointer.id);
    pointer = null;
    if (!game) return;
    for (const button of tray.children) button.removeAttribute('data-playing');
    game = null;
    delete kitten.dataset.side;
    helper.removeAttribute('data-playing');
    for (const key of ['--x','--y','--turn','--lean']) kitten.style.removeProperty(key);
    stage.replaceChildren();
    message.textContent = '';
    welcome.style.removeProperty('transform');
  }
  function finish() {
    cancel();
    done();
  }
  function begin(type, button) {
    if (!ready()) return false;
    cancel();
    start();
    const box = welcome.getBoundingClientRect();
    const toy = drawing(type);
    const target = button.getBoundingClientRect();
    game = { type, box, toy, button, down: performance.now() };
    game.from = point(target.left + target.width / 2, target.top + target.height / 2);
    if (type !== 'paw') stage.append(toy);
    helper.dataset.playing = type;
    button.dataset.playing = '';
    kitten.dataset.pose = 'hunt';
    return true;
  }
  function pose(name, x) {
    if (x != null) kitten.dataset.side = x < .5 ? 'left' : 'right';
    if (kitten.dataset.pose !== name) kitten.dataset.pose = name;
  }
  function place(x, y, rotation = 0, scale = 1) {
    const box = game.box;
    game.toy.style.transform = 'translate3d(' + (x * box.width) + 'px,' + (y * box.height) +
      'px,0) translate(-50%,-50%) rotate(' + rotation + 'deg) scale(' + scale + ')';
    const dx = clamp((x - .5) * 2, -1, 1), dy = clamp((y - .45) * 2, -1, 1);
    kitten.style.setProperty('--x', dx * 9 + 'px');
    kitten.style.setProperty('--y', dy * 8 + 'px');
    kitten.style.setProperty('--turn', dx * 13 + 'deg');
    kitten.style.setProperty('--lean', dx * 12 + 'px');
  }
  function burst(x, y, words) {
    message.textContent = words;
    for (let i = 0; i < 7; i++) {
      const bit = document.createElement('i');
      bit.textContent = i % 3 === 0 ? '♥' : '✦';
      bit.style.left = x * 100 + '%';
      bit.style.top = y * 100 + '%';
      stage.append(bit);
      const angle = (i + .5) * Math.PI / 7;
      const range = game.box.width * (.15 + .13 * (i % 2));
      const animation = bit.animate([
        { transform: 'scale(.3)', opacity: 0 },
        { opacity: 1, offset: .15 },
        { transform: 'translate(' + Math.cos(angle) * range + 'px,' + (-Math.sin(angle) * range - 12) + 'px) rotate(' + (i - 3) * 13 + 'deg)', opacity: 0 },
      ], { duration: 700 + i * 36, easing: 'ease-out' });
      animation.onfinish = () => bit.remove();
    }
  }
  function animate(duration, draw) {
    const owner = game, t0 = performance.now();
    function step(now) {
      if (!game || owner !== game) return;
      if (!ready()) return finish();
      const t = Math.max(0, (now - t0) / 1000);
      if (t >= duration) return finish();
      draw(t);
      frame = requestAnimationFrame(step);
    }
    step(t0);
  }
  function highFive(left = false) {
    const x = left ? .18 : .82;
    if (!begin('paw',tray.querySelector('[data-toy=paw]'))) return;
    pose('high-five', x);
    let hit = false;
    animate(1.34, t => {
      if (!hit && t > .38) { hit = true; burst(x, .5, '啪！'); }
    });
  }
  function feed(from) {
    const distance = Math.hypot(from.x - .5, from.y - .57);
    const flight = clamp(distance * .65, .1, .75);
    let caught = false;
    animate(flight + 1.55, t => {
      const p = Math.min(1, t / flight);
      const x = from.x + (.5 - from.x) * p;
      const y = from.y + (.57 - from.y) * p - distance * .28 * 4 * p * (1 - p);
      place(x, y, -22 * (1-p), Math.min(1,(1-p)*5));
      if (p >= 1 && !caught) { caught = true; pose('snack'); burst(.5, .56, '好香！'); }
    });
  }
  function toss(from, speed) {
    const left = from.x < .5;
    const paw = left ? .14 : .86;
    const sign = left ? -1 : 1;
    const delay = clamp(.72 - .07 * Math.abs(speed), .43, .72);
    const reach = left ? Math.min(.6, game.box.left / game.box.width) : .04;
    const travel = left ? Math.min(reach, Math.max(.04, Math.abs(from.x - paw) * .36)) : .025;
    const hitX = paw + travel * sign;
    let hit = false;
    animate(delay + 1.7, t => {
      if (t >= delay - .26 && !hit && kitten.dataset.pose !== 'swat') pose('swat', paw);
      // Start at the release point, then rebound at the paw and lose energy at each bounce.
      let x, y;
      if (t < delay) {
        const p = t / delay;
        x = from.x + (hitX - from.x) * p;
        y = from.y + (.39 - from.y) * p - 1.3 * p * (1-p);
      } else {
        if (!hit) { hit = true; burst(hitX, .4, '抓到啦'); }
        const a = t - delay;
        if (a > .36) pose(a > 1 ? 'pet' : 'hunt');
        const end = left ? .28 : .65;
        x = hitX + (end - hitX) * Math.min(a, 1) + sign * .15 * Math.sin(Math.min(a,1) * Math.PI);
        y = a < .6 ? .39 - .73 * a + 2.45 * a * a
          : a < 1.02 ? .834 - 3.55 * (a - .6) * (1.02 - a)
          : a < 1.25 ? .834 - 3.55 * (a - 1.02) * (1.25 - a) : .834;
      }
      const leap = clamp((t-delay+.29) / .6,0,1);
      const lift = 4 * leap * (1-leap);
      welcome.style.transform = 'translate(' + (sign * travel * lift * 100) + '%,' + (-4 * lift) + '%)';
      place(x, y, 440 * sign * Math.min(t, delay + 1.25), clamp((delay + 1.68 - t) * 4,0,1));
    });
  }
  function tease() {
    let swat = -1, lastTouch = -1;
    const toy = game.toy;
    const cord = document.createElement('div');
    cord.className = 'toy-cord';
    stage.insertBefore(cord, toy);
    animate(7.5, t => {
      const manual = game.target && performance.now() - game.target.time < 750;
      const x = manual ? game.target.x : .43 - .51 * Math.cos(t * 2.7);
      const y = manual ? game.target.y : .26 + .16 * Math.cos(t * 5.4);
      const px = clamp(x, -.45, 1), py = clamp(y, -.1, .85);
      place(px, py, 115 + 32 * Math.sin(t*4), clamp((7.5-t)*4,0,1));
      cord.style.transform = 'translate(' + px * game.box.width + 'px,' + py * game.box.height + 'px) rotate(' + (Math.sin(t*2.7)*22-15) + 'deg)';
      if (t - swat > .68 && Math.abs(px-.5) > .21 && py > .21 && py < .69) {
        swat = t;
        pose('swat',px);
      }
      if (t - swat > .59) pose('hunt');
      if (t - swat > .23 && t - swat < .53 && lastTouch !== swat) {
        lastTouch=swat;
        burst(px,py,'');
      }
    });
  }
  function launch(type, button, release, speed = 0) {
    if (type === 'paw') return highFive();
    if (!game?.dragging && !begin(type,button)) return;
    const from = release || game.from;
    game.dragging = false;
    if (type === 'fish') feed(from);
    if (type === 'yarn') toss(from,speed);
    if (type === 'wand') tease();
  }

  for (const [type,label,hint] of [
    ['fish','喂鱼','拖到嘴边喂比鲁，也可以点一下'],
    ['wand','逗猫','点一下，再移动鼠标或手指逗比鲁'],
    ['yarn','抛球','拖动并松开毛线球，或点一下抛出'],
    ['paw','击掌','和比鲁击掌，也可以直接点它的小爪子'],
  ]) {
    const button = document.createElement('button');
    button.type = 'button';
    button.title = hint;
    button.setAttribute('aria-label', label);
    button.dataset.toy = type;
    button.append(drawing(type), label);
    tray.append(button);
    button.onclick = event => {
      if (event.detail && button.dataset.dragged) return;
      launch(type,button);
    };
    if (type === 'paw') continue;
    button.onpointerdown = event => {
      if (!event.isPrimary || event.button !== 0 || !ready()) return;
      delete button.dataset.dragged;
      pointer = { button, id:event.pointerId, x:event.clientX, y:event.clientY, t:event.timeStamp, speed:0 };
      button.setPointerCapture(event.pointerId);
    };
    button.onpointermove = event => {
      if (!pointer || event.pointerId !== pointer.id) return;
      if (!pointer.started) {
        if (Math.hypot(event.clientX-pointer.x,event.clientY-pointer.y)<5) return;
        const held = pointer;
        pointer = null;
        if (!begin(type,button)) return;
        pointer = held;
        pointer.started = true;
        game.dragging = true;
        button.dataset.dragged = 'true';
        if (type === 'wand') {
          game.dragging = false;
          tease();
        }
      }
      pointer.speed = (event.clientX-pointer.x) / Math.max(event.timeStamp-pointer.t,1);
      pointer.t = event.timeStamp;
      pointer.x = event.clientX;
      pointer.y = event.clientY;
      if (type !== 'wand') {
        const {x,y}=point(event.clientX,event.clientY);
        place(x, y, type === 'yarn' ? (x-.5)*250 : -12);
      }
    };
    button.onpointerup = event => {
      if (pointer?.id !== event.pointerId) return;
      const speed = pointer.speed;
      pointer = null;
      if (game?.dragging) launch(type,button,point(event.clientX,event.clientY),speed);
    };
    button.onpointercancel = () => { pointer = null; if (game) finish(); };
  }
  window.addEventListener('pointermove', event => {
    if (game?.type === 'wand') game.target = { ...point(event.clientX,event.clientY), time:performance.now() };
  }, {passive:true});
  window.addEventListener('resize', () => { if (game) finish(); });
  document.addEventListener('keydown', event => {
    if (game && event.key === 'Escape') { event.preventDefault(); finish(); }
  });
  document.addEventListener('pointerdown', event => {
    if (game && !helper.contains(event.target)) finish();
  });
  let previous;
  function solo() {
    if (game || pointer || !ready()) return false;
    const type = previous === 'wand' ? 'yarn' : previous === 'yarn' ? 'wand'
      : Math.random() < .5 ? 'wand' : 'yarn';
    previous = type;
    const button = tray.querySelector('[data-toy=' + type + ']');
    if (!begin(type,button)) return false;
    game.solo = true;
    if (type === 'wand') tease();
    else toss({x:-.26, y:.81},0);
    return true;
  }
  return {
    get active(){ return !!game; },
    get automatic(){ return !!game?.solo; },
    cancel, highFive, solo,
  };
}
