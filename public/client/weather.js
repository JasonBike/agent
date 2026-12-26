// A single, transparent canvas sits over the background and under every control.
// The three coast paintings share a 1585 × 992 coordinate system. Nothing here
// modifies the artwork or reads pixels from user attachments.
const TAU = Math.PI * 2;
const W = 1585, H = 992;
const random = Math.random;
const clamp = (n, lo, hi) => Math.max(lo, Math.min(n, hi));

function glowSprite() {
  const glow = document.createElement('canvas');
  glow.width = glow.height = 80;
  const ctx = glow.getContext('2d');
  if (!ctx) return null;
  const fill = ctx.createRadialGradient(40, 40, 0, 40, 40, 40);
  fill.addColorStop(0, '#ffffe8');
  fill.addColorStop(.1, '#ffeabece');
  fill.addColorStop(.32, '#ffcd6855');
  fill.addColorStop(1, '#ffcf7000');
  ctx.fillStyle = fill;
  ctx.fillRect(0, 0, 80, 80);
  return glow;
}

function splash(ctx, age, x, y, size) {
  if (age < 0 || age > 1.4) return;
  ctx.strokeStyle = '#edffff';
  ctx.fillStyle = '#e4fcff';
  ctx.globalAlpha = .8 * (1 - age / 1.4);
  ctx.beginPath();
  ctx.ellipse(x, y + age * 4, size * (.23 + age), size * age * .15, 0, 0, TAU);
  ctx.stroke();
  for (let i = -11; i <= 11; i++) {
    const vy = -(.54 + .73 * Math.abs(Math.sin(128.3 * i + 3.6)));
    const offset = size * age * (vy + 1.6 * age);
    if (offset > 0) continue;
    ctx.beginPath();
    ctx.arc(x + size * i * (.009 + .088 * age), y + offset, i % 2 ? 1.2 : 1.9, 0, TAU);
    ctx.fill();
  }
}

// The arc crosses the waterline twice. The body pitches with its velocity;
// only the part above the water is visible, including entry and exit.
function breach(ctx, elapsed, x, y, size, night) {
  const t = elapsed / 1.75;
  const surfaceX = x + (t - .5) * 2.1 * size;
  if (t < 1.15) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(x - 3 * size, y - 2.5 * size, size * 6, size * 2.5);
    ctx.clip();
    ctx.translate(surfaceX, y + size * (.61 - 5.4 * t * (1 - t)));
    ctx.rotate(Math.atan2(5.4 * (2 * t - 1), 2.1));
    ctx.scale(size / 100, size / 100);
    ctx.fillStyle = night ? '#255282' : '#357a9d';
    ctx.strokeStyle = night ? '#9cd9f3' : '#194c76';
    ctx.lineWidth = 1.7;
    ctx.beginPath();
    ctx.moveTo(-42, 4);
    ctx.bezierCurveTo(-26, -14, -10, -23, 21, -21);
    ctx.quadraticCurveTo(45, -21, 48, -4);
    ctx.bezierCurveTo(45, 24, 4, 31, -43, 11);
    ctx.quadraticCurveTo(-51, 22, -69, 25);
    ctx.quadraticCurveTo(-68, 11, -55, 6);
    ctx.quadraticCurveTo(-68, 3, -75, -14);
    ctx.quadraticCurveTo(-54, -14, -42, 4);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#d3f1f5';
    ctx.beginPath();
    ctx.moveTo(-32, 10);
    ctx.bezierCurveTo(9, 20, 39, 7, 46, -1);
    ctx.bezierCurveTo(36, 22, 9, 26, -32, 10);
    ctx.fill();
    ctx.fillStyle = '#163d62';
    ctx.beginPath();
    ctx.moveTo(7, 7);
    ctx.quadraticCurveTo(2, 19 + 7 * t, -19, 26);
    ctx.quadraticCurveTo(-12, 8, 7, 7);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(24, -1, 2.7, 0, TAU);
    ctx.fill();
    ctx.restore();
  }
  splash(ctx, elapsed - .1, x - size * .86, y, size);
  splash(ctx, elapsed - 1.32, x + size * .82, y, size);
}

export function createCoastWeather(canvas) {
  const ctx = canvas.getContext('2d');
  const glow = glowSprite();
  if (!ctx || !glow) return () => {};
  const app = canvas.parentElement;
  let width, height, left, top, scale, previous, frame;
  let phase, sky, seconds = 0, nextWhale = 15, whale, wind = 0;
  let drops = [];
  const sparks = Array.from({ length: 82 }, () => ({
    x: 410 + random() * 710, y: 613 + random() * 70, phase: random() * TAU, size: random() + .4,
  }));

  function resize() {
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    const ratio = Math.min(1.5, devicePixelRatio || 1);
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    const style = getComputedStyle(app);
    scale = Math.max(width / W, height / H);
    left = (width - W * scale) * parseFloat(style.backgroundPositionX) / 100;
    top = (height - H * scale) * parseFloat(style.backgroundPositionY) / 100;
    whale = null;
    const count = sky === 'rain' ? clamp(Math.round(width * height / 5900), 80, 320) : 0;
    drops = Array.from({ length: count }, () => ({
      x: random() * (width + 34), y: random() * height, depth: random(), phase: random() * TAU,
    }));
  }

  function summon(x) {
    if (whale || sky === 'rain') return;
    const size = clamp(Math.min(width * .09, height * .1), 31, 96);
    const start = Math.max(size * 1.6, left + 470 * scale);
    const end = Math.min(width - size * 1.6, left + 1050 * scale);
    if (end < start) return;
    whale = { x: clamp(x, start, end), y: top + 667 * scale, size, born: seconds };
    nextWhale = seconds + 42 + random() * 40;
  }

  function onShore(event) {
    if (event.target.closest('input, textarea, button, select, a, label, form, [contenteditable]')) return;
    const y = (event.clientY - top) / scale;
    if (y >= 607 && y < 745) summon(event.clientX);
  }

  function rain(dt) {
    wind = Math.sin(seconds * .55) * .14 + .18;
    ctx.strokeStyle = '#d3ebff';
    for (const d of drops) {
      // Fine streaks fall more slowly in the distance.
      const delta = dt * (185 + 465 * d.depth);
      d.x -= delta * wind;
      d.y += delta;
      if (d.y > height + 24) {
        d.y = -14;
        d.x = random() * width;
      }
      if (d.x < -6) d.x = width + 6;
      const length = 6 + 20 * d.depth;
      ctx.globalAlpha = .15 + .27 * d.depth;
      ctx.lineWidth = .5 + d.depth;
      ctx.beginPath();
      ctx.moveTo(d.x, d.y);
      ctx.lineTo(d.x + length * wind, d.y - length);
      ctx.stroke();
    }
    // A second depth plane: beads collect on the glass and slide intermittently.
    for (let i = 0; i < drops.length / 8; i++) {
      const d = drops[i];
      const cycle = (d.phase / TAU + seconds / (7 + d.depth * 9)) % 1;
      const x = (i * 843.7 + Math.cos(cycle * TAU) * 4) % width;
      const y = height * (.55 * cycle + .45 * cycle ** 5);
      const radius = 1.8 + d.depth * 2.7;
      ctx.lineWidth = 1.1;
      ctx.globalAlpha = Math.sin(cycle * Math.PI) * .52;
      ctx.beginPath();
      ctx.arc(x, y, radius, Math.PI, Math.PI * 1.65);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(x, y, radius, .3, 2.2);
      ctx.stroke();
    }
  }

  function shimmer() {
    const sunset = phase === 'dusk';
    const night = phase === 'night';
    ctx.save();
    ctx.translate(left, top);
    ctx.scale(scale, scale);
    ctx.globalCompositeOperation = 'lighter';
    for (const spark of sparks) {
      const x = spark.x + Math.sin(seconds + spark.phase) * 8;
      if (left + x * scale < 0 || left + x * scale > width) continue;
      const y = spark.y + Math.sin(seconds * 1.3 + spark.phase) * 1.2;
      const strength = Math.max(0, Math.sin(seconds * (1 + spark.size) + spark.phase)) ** 6;
      if (strength < .04) continue;
      const r = (.65 + strength) * spark.size;
      ctx.globalAlpha = strength * .88;
      ctx.fillStyle = sunset || night ? '#ffc877' : '#cff9ff';
      ctx.fillRect(x - 4 * r, y, 8 * r, 1.4);
      ctx.fillRect(x, y - r, 1.25, 2 * r);
    }
    if (night || sunset) {
      ctx.globalAlpha = .57 + .34 * Math.sin(seconds * 1.62);
      ctx.drawImage(glow, 94, 442, 84, 84);
      for (let i = 0; i < 26; i++) {
        const x = (i * 171) % W + 28 * Math.sin(i + seconds * .48);
        const y = 858 + 59 * Math.sin(i * 1.73 + seconds * .5) + 30 * Math.cos(i);
        ctx.globalAlpha = .28 + .7 * Math.sin(i + seconds * .81) ** 2;
        const r = 9 + 5 * Math.sin(i);
        ctx.drawImage(glow, x - r, y - r, r * 2, r * 2);
      }
    }
    ctx.restore();
    if (night) {
      const t = ((seconds + 9) % 18 - 14) / 1.35;
      if (t < 0 || t > 1) return;
      const x = width * (.82 - .49 * t);
      const y = height * (.015 + .23 * t);
      ctx.globalAlpha = Math.sin(t * Math.PI);
      ctx.drawImage(glow, x - 12, y - 12, 24, 24);
      const length = width * .14;
      const light = ctx.createLinearGradient(x, y, x + length, y - height * .065);
      light.addColorStop(0, '#fff4da');
      light.addColorStop(1, '#ffe9c400');
      ctx.strokeStyle = light;
      ctx.lineWidth = 1.7;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + length, y - height * .065);
      ctx.stroke();
    }
  }

  function draw(now) {
    frame = requestAnimationFrame(draw);
    if (now - previous < 32) return;
    const dt = Math.min((now - previous) / 1000, .09);
    seconds += dt;
    previous = now;
    ctx.clearRect(0, 0, width, height);
    if (!width || !height) return;
    if (sky === 'rain') return rain(dt);
    shimmer();
    if (seconds > nextWhale) summon(width * .36);
    if (whale) {
      const elapsed = seconds - whale.born;
      if (elapsed >= 2.75) whale = null;
      else breach(ctx, elapsed, whale.x, whale.y, whale.size, phase === 'night');
    }
  }

  return function activate(active, nextPhase, nextSky) {
    if (frame && active && phase === nextPhase && sky === nextSky) return;
    if (frame) {
      window.removeEventListener('resize', resize);
      app.removeEventListener('click', onShore);
      cancelAnimationFrame(frame);
      frame = null;
      canvas.hidden = true;
      canvas.width = canvas.height = 0;
      drops = [];
    }
    if (!active) return;
    phase = nextPhase;
    sky = nextSky;
    canvas.hidden = false;
    resize();
    seconds = 0;
    nextWhale = 15;
    previous = performance.now();
    window.addEventListener('resize', resize);
    app.addEventListener('click', onShore);
    frame = requestAnimationFrame(draw);
  };
}
