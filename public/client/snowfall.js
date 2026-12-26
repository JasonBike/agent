// All decoration stays on one non-interactive layer behind the controls.
// The light positions use the artwork's native coordinates.
const lights = [
  [65, 408, 32], [229, 493, 19], [1539, 48, 18], [1382, 174, 8], [1178, 278, 8],
  [48, 487, 7], [93, 505, 10], [74, 553, 10], [143, 581, 11], [11, 625, 8],
  [89, 651, 9], [157, 679, 10], [58, 696, 9], [27, 759, 10], [164, 791, 10],
  [211, 750, 8], [1244, 685, 9],
];

export function createSnowfall(canvas) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return () => {};
  const flakes = [];
  let holiday = false;
  const random = Math.random;
  let width, height, scale, left, top, frame, previous, seconds = 0;
  let pointerX = -500, pointerY = -500, gust = 0;

  // Reuse a soft halo instead of allocating gradients on every frame.
  const halo = document.createElement('canvas');
  halo.width = halo.height = 96;
  const brush = halo.getContext('2d');
  if (!brush) return () => {};
  const gradient = brush.createRadialGradient(48, 48, 0, 48, 48, 48);
  gradient.addColorStop(0, '#fffad9');
  gradient.addColorStop(0.15, '#ffcb62aa');
  gradient.addColorStop(1, '#ff8e1200');
  brush.fillStyle = gradient;
  brush.fillRect(0, 0, 96, 96);

  function resize() {
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    const ratio = Math.min(1.5, devicePixelRatio || 1);
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    const background = getComputedStyle(canvas.parentElement);
    scale = Math.max(width / 1585, height / 992);
    left = (width - 1585 * scale) * parseFloat(background.backgroundPositionX) / 100;
    top = (height - 992 * scale) * parseFloat(background.backgroundPositionY) / 100;
    const count = Math.min(200, Math.max(55, Math.round(width * height / 7200)));
    flakes.length = 0;
    for (let i = 0; i < count; i++) {
      const depth = random() ** 2;
      flakes.push({
        x: random() * width, y: random() * height, phase: random() * Math.PI * 2,
        radius: .65 + 2.1 * depth, speed: 18 + depth * 47, crystal: i % 17 === 0,
      });
    }
  }

  function drift(event) {
    pointerX = event.clientX;
    pointerY = event.clientY;
    gust = Math.max(-125, Math.min(125, gust + event.movementX * 2));
  }

  function draw(now) {
    frame = requestAnimationFrame(draw);
    const elapsed = now - previous;
    if (elapsed < 32) return;
    const dt = Math.min(elapsed / 1000, .08);
    previous = now;
    seconds += dt;
    gust *= Math.exp(-dt * 3);
    ctx.clearRect(0, 0, width, height);
    ctx.globalCompositeOperation = 'lighter';
    for (const [px, py, size] of holiday ? lights : []) {
      const x = left + px * scale;
      const y = top + py * scale;
      if (x < -40 || x > width + 40) continue;
      const wave = .5 + .5 * Math.sin(seconds * (1.5 + px % 5 * .27) + py);
      const r = size * scale * (1 + wave * .6);
      ctx.globalAlpha = .18 + wave * .7;
      ctx.drawImage(halo, x - r, y - r, r * 2, r * 2);
    }
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = ctx.strokeStyle = '#fff';
    for (const flake of flakes) {
      const { radius, speed, phase } = flake;
      const distance = (flake.x - pointerX) ** 2 + (flake.y - pointerY) ** 2;
      const breeze = 7 + Math.sin(seconds * .62 + phase) * 13 + gust * Math.max(0, 1 - distance / 36000);
      flake.x += breeze * dt * radius;
      flake.y += speed * dt;
      if (flake.x > width + 9) flake.x = -8;
      if (flake.x < -9) flake.x = width + 8;
      if (flake.y > height + 9) {
        flake.y = -8;
        flake.x = random() * width;
      }
      ctx.globalAlpha = .28 + .15 * radius + .12 * Math.sin(phase + seconds);
      ctx.beginPath();
      if (flake.crystal) {
        const angle = phase + seconds * .36;
        const r = 3.5 + radius;
        for (let arm = 0; arm < 6; arm++) {
          const a = angle + arm * Math.PI / 3;
          const dx = r * Math.cos(a), dy = r * Math.sin(a);
          ctx.moveTo(flake.x, flake.y);
          ctx.lineTo(flake.x + dx, flake.y + dy);
          for (const side of [-1, 1]) {
            ctx.moveTo(flake.x + dx * .53, flake.y + dy * .53);
            ctx.lineTo(flake.x + dx * .76 + side * dy * .23, flake.y + dy * .76 - side * dx * .23);
          }
        }
        ctx.stroke();
      } else {
        ctx.arc(flake.x, flake.y, radius, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  return function setActive(active, festive = true) {
    holiday = festive;
    if (Boolean(frame) === active) return;
    if (active) {
      canvas.hidden = false;
      resize();
      window.addEventListener('resize', resize);
      window.addEventListener('pointermove', drift, { passive: true });
      previous = performance.now();
      frame = requestAnimationFrame(draw);
    } else {
      cancelAnimationFrame(frame);
      frame = null;
      window.removeEventListener('resize', resize);
      window.removeEventListener('pointermove', drift);
      canvas.hidden = true;
      canvas.width = canvas.height = 0;
    }
  };
}
