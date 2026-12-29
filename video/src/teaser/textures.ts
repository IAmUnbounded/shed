// Canvas painters for the launch film: the desk's wood grain, the keyboard legends, the laptop display
// (a wall of agent terminals, then the real Shed screens in a browser tab) and the phone display (the real Shed approve flow).
import {SPRITES} from '../shed-tour';
import SHOTS from '../../public/teaser/shots.json';
import {T, ScreenKind, ScreenMode, clamp01, easeOut, mix, ramp, smooth} from './timeline';

const MONO = "'IBM Plex Mono', monospace";
const SANS = "'IBM Plex Sans', sans-serif";

// ---------- tileable value noise ----------
const hash = (x: number, y: number, s: number) => {
  let h = (x * 374761393 + y * 668265263 + s * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
};
const noise = (x: number, y: number, px: number, py: number, s: number) => {
  const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy);
  const g = (a: number, b: number) => hash(((a % px) + px) % px, ((b % py) + py) % py, s);
  const a = g(ix, iy), b = g(ix + 1, iy), c = g(ix, iy + 1), d = g(ix + 1, iy + 1);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
};
const fbm = (u: number, v: number, fx: number, fy: number, s: number, oct = 3) => {
  let sum = 0, amp = 0.5, norm = 0;
  for (let o = 0; o < oct; o++) {
    const m = 1 << o;
    sum += amp * noise(u * fx * m, v * fy * m, fx * m, fy * m, s + o);
    norm += amp; amp *= 0.5;
  }
  return sum / norm;
};

/** Lacquered dark mahogany, grain running along x. Tiles seamlessly. */
export const paintWood = (size = 1024) => {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  const dark = [44, 15, 8], mid = [70, 25, 13], light = [96, 38, 20];
  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      // broad colour drift, long soft streaks, and thin darker grain lines that wander
      const drift = fbm(u, v, 2, 3, 5);
      const streak = fbm(u, v, 3, 48, 11, 3);
      const wander = fbm(u, v, 2, 5, 17) * 3;
      const line = Math.pow(0.5 + 0.5 * Math.sin(2 * Math.PI * (v * 64 + wander)), 14);
      const pores = noise(u * 512, v * 1024, 512, 1024, 3);
      let t = 0.45 * drift + 0.4 * streak + 0.15 * pores - 0.22 * line;
      t = Math.min(1, Math.max(0, (t - 0.28) * 2.2));
      const k = t < 0.5 ? t * 2 : (t - 0.5) * 2;
      const [a, b] = t < 0.5 ? [dark, mid] : [mid, light];
      const i = (y * size + x) * 4;
      img.data[i] = a[0] + (b[0] - a[0]) * k;
      img.data[i + 1] = a[1] + (b[1] - a[1]) * k;
      img.data[i + 2] = a[2] + (b[2] - a[2]) * k;
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return c;
};

// ---------- keyboard ----------
export const KEY_U = 0.0185; // key pitch in metres
export const KB = {w: 14.5 * KEY_U, d: 0.5 * KEY_U + 5 * KEY_U, z0: -0.0975};
type Key = {x: number; z: number; w: number; d: number; label: string};
const ROWS: [number, [string, number][]][] = [
  [0.5, [['esc', 1.5], ...Array.from({length: 12}, (_, i) => [`F${i + 1}`, 1] as [string, number]), ['', 1]]],
  [1, [['~', 1], ...'1234567890-='.split('').map(k => [k, 1] as [string, number]), ['delete', 1.5]]],
  [1, [['tab', 1.5], ...'QWERTYUIOP[]\\'.split('').map(k => [k, 1] as [string, number])]],
  [1, [['caps', 1.75], ...'ASDFGHJKL;\''.split('').map(k => [k, 1] as [string, number]), ['return', 1.75]]],
  [1, [['shift', 2.25], ...'ZXCVBNM,./'.split('').map(k => [k, 1] as [string, number]), ['shift', 2.25]]],
  [1, [['fn', 1], ['control', 1], ['option', 1], ['command', 1.25], ['', 5], ['command', 1.25], ['option', 1], ['◀', 1], ['▲▼', 1], ['▶', 1]]],
];
/** Key rectangles in metres, relative to the keyboard's top-left corner (x right, z toward the viewer). */
export const keyLayout = (): Key[] => {
  const keys: Key[] = [];
  let z = 0;
  for (const [h, row] of ROWS) {
    let x = 0;
    for (const [label, w] of row) {
      keys.push({x, z, w: w * KEY_U, d: h * KEY_U, label});
      x += w * KEY_U;
    }
    z += h * KEY_U;
  }
  return keys;
};
/** Backlit legends, drawn on a transparent canvas that lies over the keys. */
export const paintLegends = () => {
  const W = 2048, H = Math.round((2048 * KB.d) / KB.w);
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const ctx = c.getContext('2d')!;
  const s = W / KB.w;
  ctx.fillStyle = 'rgba(235,235,235,0.9)';
  ctx.textBaseline = 'middle';
  for (const k of keyLayout()) {
    if (!k.label) continue;
    const small = k.label.length > 2;
    ctx.font = `${small ? 17 : 26}px ${SANS}`;
    ctx.textAlign = small ? (k.x < KB.w / 2 ? 'left' : 'right') : 'center';
    const cx = small ? (k.x < KB.w / 2 ? (k.x + 0.003) * s : (k.x + k.w - 0.003) * s) : (k.x + k.w / 2) * s;
    const cy = small ? (k.z + k.d - 0.004) * s : (k.z + k.d / 2) * s;
    ctx.fillText(k.label.length === 2 && k.label.startsWith('F') ? k.label : k.label, cx, cy);
  }
  return c;
};

// ---------- pixel sprites ----------
const drawSprite = (ctx: CanvasRenderingContext2D, name: keyof typeof SPRITES, x: number, y: number, px: number) => {
  const sp = SPRITES[name];
  sp.rows.forEach((row, ry) => {
    for (let rx = 0; rx < row.length; rx++) {
      const k = row[rx];
      if (k === '.') continue;
      const col = sp.colors[k];
      ctx.fillStyle = Array.isArray(col) ? (rx < row.length / 2 ? col[0] : col[1]) : col;
      ctx.fillRect(x + rx * px, y + ry * px, px, px);
    }
  });
};

// ---------- laptop display ----------
type L = {t: string; c?: string};
const G = '#8f9a93', W = '#e6e1d6', OR = '#d9774f', GR = '#5fc28f', RD = '#e0675a', DIM = '#5d6862', AM = '#e3a44b', BL = '#7aa7e8';
type Pane = {title: string; sprite: keyof typeof SPRITES; name: string; sub: string; lines: L[]; rate: number; offset: number; spin?: string};
const PANES: Pane[] = [
  {title: 'claude — web-app', sprite: 'claude', name: 'Claude Code', sub: '~/code/web-app', rate: 11, offset: 5, spin: '✻ Thinking… (esc to interrupt)', lines: [
    {t: '> Make the checkout page load faster', c: W}, {t: ''}, {t: '● Read(src/checkout/page.tsx)', c: W}, {t: '  ⎿ Read 214 lines', c: G},
    {t: '● Read(src/checkout/cart-summary.tsx)', c: W}, {t: '  ⎿ Read 88 lines', c: G}, {t: '● The cart total is fetched three times on load.', c: W},
    {t: '● Update(src/checkout/page.tsx)', c: W}, {t: '  ⎿ Updated with 12 additions and 4 removals', c: G}, {t: '   41 - const total = await getTotal(cart);', c: RD},
    {t: '   41 + const total = useCartTotal(cart);', c: GR}, {t: '● Bash(npm run build)', c: W}, {t: '  ⎿ ✓ Compiled in 8.2s', c: GR}, {t: '● Bash(npm run lighthouse -- /checkout)', c: W},
    {t: '  ⎿ Performance 71 → 94', c: GR}, {t: '● Now checking the image sizes…', c: W}, {t: '● Read(public/hero.png)', c: W}, {t: '  ⎿ 2.4 MB', c: AM},
  ]},
  {title: 'codex — orders-api', sprite: 'codex', name: 'Codex', sub: '~/code/orders-api', rate: 13, offset: 0, spin: '◦ Working (1m 12s • esc to interrupt)', lines: [
    {t: '› Add pagination to the orders API', c: W}, {t: ''}, {t: '• Explored', c: W}, {t: '  └ Read routes/orders.ts, db/orders.sql', c: G},
    {t: '• Edited routes/orders.ts (+18 -3)', c: W}, {t: '    27 +  const limit = Number(q.limit ?? 50);', c: GR}, {t: '    28 +  const cursor = q.cursor ?? null;', c: GR},
    {t: '• Ran npm test', c: W}, {t: '  └ 42 passed', c: GR}, {t: '• Edited README.md (+9)', c: W}, {t: '• Ran curl localhost:4378/orders?limit=2', c: W},
    {t: '  └ {"items":[…],"cursor":"b3Jk"}', c: G}, {t: '• Asking web-app about the client…', c: W}, {t: '  └ waiting for a reply', c: AM},
  ]},
  {title: 'gemini — ops', sprite: 'gemini', name: 'Gemini CLI', sub: '~/code/ops', rate: 15, offset: 9, spin: '⠋ Analyzing logs…', lines: [
    {t: '> Summarise today\'s error logs', c: W}, {t: ''}, {t: '✦ Reading logs/2026-12-05.log', c: BL}, {t: '  412 errors · 3 unique', c: G},
    {t: '✦ ECONNRESET on /orders — 61%', c: W}, {t: '✦ Timeout on /payments — 27%', c: W}, {t: '✦ 404 on /favicon.ico — 12%', c: W},
    {t: '✦ Checking the deploy at 14:02…', c: BL}, {t: '  pool size dropped from 20 to 5', c: AM}, {t: '✦ Writing summary.md', c: BL},
  ]},
];
const PROMPT: L[] = [
  {t: '> Fix the flaky login test', c: W}, {t: ''}, {t: '● The test races the session cookie.', c: W}, {t: '● Update(tests/login.test.js)', c: W}, {t: ''},
  {t: ' ╭──────────────────────────────────────────╮', c: DIM}, {t: ' │ Edit file  tests/login.test.js', c: W}, {t: ' │  12   await page.click("#sign-in");', c: G},
  {t: ' │  13 - expect(page.url()).toBe("/home");', c: RD}, {t: ' │  13 + await page.waitForResponse(/auth/);', c: GR}, {t: ' │  14 + expect(page.url()).toBe("/home");', c: GR},
  {t: ' ╰──────────────────────────────────────────╯', c: DIM}, {t: ' Do you want to make this edit to login.test.js?', c: W}, {t: ' ❯ 1. Yes', c: OR},
  {t: '   2. Yes, allow all edits during this session', c: G}, {t: '   3. No, and tell Claude what to do differently', c: G},
];

const SPIN = '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏';
const round = (ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) => {
  ctx.beginPath(); ctx.roundRect(x, y, w, h, r);
};

const paintPane = (ctx: CanvasRenderingContext2D, f: number, x: number, y: number, w: number, h: number, title: string, right: string | null, body: (cx: number, cy: number, cw: number, ch: number) => void) => {
  ctx.save();
  round(ctx, x, y, w, h, 14); ctx.fillStyle = '#101412'; ctx.fill();
  ctx.lineWidth = 2; ctx.strokeStyle = '#2a312d'; ctx.stroke();
  ctx.clip();
  ctx.fillStyle = '#1c211e'; ctx.fillRect(x, y, w, 48);
  ['#ff5f57', '#febc2e', '#28c840'].forEach((c, i) => { ctx.beginPath(); ctx.arc(x + 26 + i * 26, y + 24, 8, 0, Math.PI * 2); ctx.fillStyle = c; ctx.fill(); });
  ctx.fillStyle = '#9aa39d'; ctx.font = `500 22px ${SANS}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(title, x + w / 2, y + 25);
  if (right) { ctx.textAlign = 'right'; ctx.fillStyle = AM; ctx.font = `600 21px ${MONO}`; ctx.fillText(right, x + w - 22, y + 25); }
  ctx.textAlign = 'left';
  body(x + 26, y + 66, w - 52, h - 80);
  ctx.restore();
};

const paintChaos = (ctx: CanvasRenderingContext2D, f: number) => {
  const Wd = 2400, Hd = 1500;
  const bg = ctx.createLinearGradient(0, 0, Wd, Hd);
  bg.addColorStop(0, '#16201c'); bg.addColorStop(1, '#0b0f0d');
  ctx.fillStyle = bg; ctx.fillRect(0, 0, Wd, Hd);
  // menu bar
  ctx.fillStyle = '#1a1d1c'; ctx.fillRect(0, 0, Wd, 46);
  ctx.fillStyle = '#e8e8e8'; ctx.font = `600 23px ${SANS}`; ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
  ctx.fillText('Terminal', 64, 24);
  ctx.font = `400 23px ${SANS}`;
  ['Shell', 'Edit', 'View', 'Window', 'Help'].forEach((m, i) => ctx.fillText(m, 190 + i * 92, 24));
  ctx.textAlign = 'right'; ctx.fillText('Fri 10:02 PM', Wd - 40, 24);
  const gap = 16, top = 46 + gap, pw = (Wd - gap * 3) / 2, ph = (Hd - top - gap * 2) / 2;
  const boxes = [[gap, top], [gap * 2 + pw, top], [gap, top + ph + gap], [gap * 2 + pw, top + ph + gap]];
  const LH = 34;
  PANES.forEach((p, i) => {
    const [bx, by] = boxes[i];
    paintPane(ctx, f, bx, by, pw, ph, p.title, null, (cx, cy, cw, ch) => {
      drawSprite(ctx, p.sprite, cx, cy + 4, 6);
      ctx.fillStyle = W; ctx.font = `600 26px ${MONO}`; ctx.textBaseline = 'top'; ctx.fillText(p.name, cx + 118, cy + 8);
      ctx.fillStyle = G; ctx.font = `400 22px ${MONO}`; ctx.fillText(p.sub, cx + 118, cy + 44);
      const ly = cy + 100, rows = Math.floor((ch - 100 - LH) / LH);
      const shown = Math.min(p.lines.length, 2 + Math.floor((f + p.offset * 7) / p.rate));
      const first = Math.max(0, shown - rows);
      ctx.font = `400 24px ${MONO}`;
      for (let k = first; k < shown; k++) {
        const ln = p.lines[k];
        ctx.fillStyle = ln.c ?? W;
        ctx.fillText(ln.t, cx, ly + (k - first) * LH);
      }
      if (p.spin) {
        ctx.fillStyle = OR;
        const ch2 = p.sprite === 'gemini' ? SPIN[Math.floor(f / 2) % SPIN.length] + p.spin.slice(1) : p.spin;
        ctx.globalAlpha = 0.6 + 0.4 * Math.sin(f * 0.3);
        ctx.fillText(ch2, cx, ly + (shown - first) * LH + 6);
        ctx.globalAlpha = 1;
      }
    });
  });
  // the pane that has been waiting for an answer the whole time
  const [bx, by] = boxes[3];
  const mins = 12 + Math.floor(Math.max(0, f - 60) / 22);
  paintPane(ctx, f, bx, by, pw, ph, 'claude — mobile-app', `● waiting for you · ${mins}m`, (cx, cy) => {
    drawSprite(ctx, 'claude', cx, cy + 4, 6);
    ctx.fillStyle = W; ctx.font = `600 26px ${MONO}`; ctx.textBaseline = 'top'; ctx.fillText('Claude Code', cx + 118, cy + 8);
    ctx.fillStyle = G; ctx.font = `400 22px ${MONO}`; ctx.fillText('~/code/mobile-app', cx + 118, cy + 44);
    ctx.font = `400 24px ${MONO}`;
    PROMPT.forEach((ln, k) => { ctx.fillStyle = ln.c ?? W; ctx.fillText(ln.t, cx, cy + 100 + k * 33); });
    if (Math.floor(f / 16) % 2 === 0) { ctx.fillStyle = '#d8d3c8'; ctx.fillRect(cx + 4, cy + 100 + PROMPT.length * 33 + 4, 14, 26); }
  });
};

// ---------- the browser Shed runs in ----------
// Shed is a web page on localhost, so on the laptop it sits in a browser tab: menu bar, tab strip, address bar, page.
const BAR = {menu: 46, tabs: 74, tool: 84};
const PAGE_Y = BAR.menu + BAR.tabs + BAR.tool; // the page area below is 2400x1296, the size the screens were captured at
export const SHED_URL = 'localhost:4378';
const icon = (ctx: CanvasRenderingContext2D, draw: () => void, color = '#5f6368', lw = 3.4) => {
  ctx.save(); ctx.strokeStyle = color; ctx.fillStyle = color; ctx.lineWidth = lw; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  ctx.beginPath(); draw(); ctx.restore();
};

const tab = (ctx: CanvasRenderingContext2D, x0: number, x1: number, active: boolean, title: string, fav: (x: number, y: number) => void) => {
  const top = BAR.menu + 10, bot = BAR.menu + BAR.tabs, r = 16, flare = 12;
  if (active) {
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.moveTo(x0 - flare, bot);
    ctx.arcTo(x0, bot, x0, bot - flare, flare);
    ctx.arcTo(x0, top, x0 + r, top, r);
    ctx.arcTo(x1, top, x1, top + r, r);
    ctx.arcTo(x1, bot, x1 + flare, bot, flare);
    ctx.lineTo(x1 + flare, bot);
    ctx.closePath(); ctx.fill();
  }
  const cy = (top + bot) / 2 + 2;
  fav(x0 + 22, cy - 15);
  ctx.save();
  ctx.beginPath(); ctx.rect(x0 + 64, top, x1 - x0 - 120, bot - top); ctx.clip();
  ctx.fillStyle = active ? '#1f1f1f' : '#6b7075'; ctx.font = `${active ? 500 : 400} 23px ${SANS}`; ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
  ctx.fillText(title, x0 + 64, cy);
  ctx.restore();
  // the title fades out before the close button, as browsers do
  const fade = ctx.createLinearGradient(x1 - 96, 0, x1 - 56, 0);
  const bg = active ? '255,255,255' : '223,227,232';
  fade.addColorStop(0, `rgba(${bg},0)`); fade.addColorStop(1, `rgba(${bg},1)`);
  ctx.fillStyle = fade; ctx.fillRect(x1 - 96, top + 4, 40, bot - top - 8);
  icon(ctx, () => { ctx.moveTo(x1 - 40, cy - 8); ctx.lineTo(x1 - 24, cy + 8); ctx.moveTo(x1 - 24, cy - 8); ctx.lineTo(x1 - 40, cy + 8); ctx.stroke(); }, '#5f6368', 2.6);
};

const paintBrowser = (ctx: CanvasRenderingContext2D, page: HTMLImageElement, favicon: HTMLImageElement) => {
  const Wd = 2400;
  // macOS menu bar
  ctx.fillStyle = '#1a1d1c'; ctx.fillRect(0, 0, Wd, BAR.menu);
  ctx.fillStyle = '#e8e8e8'; ctx.font = `600 23px ${SANS}`; ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
  ctx.fillText('Chrome', 64, 24);
  ctx.font = `400 23px ${SANS}`;
  let mx = 178;
  for (const m of ['File', 'Edit', 'View', 'History', 'Bookmarks', 'Profiles', 'Tab', 'Window', 'Help']) { ctx.fillText(m, mx, 24); mx += ctx.measureText(m).width + 38; }
  ctx.textAlign = 'right'; ctx.fillText('Fri 10:02 PM', Wd - 40, 24);
  // tab strip
  const ty = BAR.menu;
  ctx.fillStyle = '#dfe3e8'; ctx.fillRect(0, ty, Wd, BAR.tabs);
  ['#ff5f57', '#febc2e', '#28c840'].forEach((c, i) => { ctx.fillStyle = c; ctx.beginPath(); ctx.arc(40 + i * 32, ty + BAR.tabs / 2 + 1, 10, 0, Math.PI * 2); ctx.fill(); });
  tab(ctx, 150, 640, true, 'Shed — your agent task plane', (x, y) => {
    ctx.imageSmoothingEnabled = false; ctx.drawImage(favicon, x, y, 30, 30); ctx.imageSmoothingEnabled = true;
  });
  tab(ctx, 652, 1080, false, 'Rise Bakery — Fresh sourdough', (x, y) => {
    ctx.fillStyle = '#a6573d'; round(ctx, x + 1, y + 1, 28, 28, 7); ctx.fill();
    ctx.fillStyle = '#fff3e2'; ctx.font = `700 19px ${SANS}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText('R', x + 15, y + 16); ctx.textAlign = 'left';
  });
  ctx.fillStyle = '#c4c8cd'; ctx.fillRect(1082, ty + 24, 2, 34);
  icon(ctx, () => { const x = 1122, y = ty + BAR.tabs / 2 + 4; ctx.moveTo(x - 11, y); ctx.lineTo(x + 11, y); ctx.moveTo(x, y - 11); ctx.lineTo(x, y + 11); ctx.stroke(); });
  // toolbar: back, forward, reload, address bar
  const by = BAR.menu + BAR.tabs, cy = by + BAR.tool / 2;
  ctx.fillStyle = '#ffffff'; ctx.fillRect(0, by, Wd, BAR.tool);
  icon(ctx, () => { ctx.moveTo(62, cy); ctx.lineTo(36, cy); ctx.moveTo(47, cy - 11); ctx.lineTo(36, cy); ctx.lineTo(47, cy + 11); ctx.stroke(); });
  icon(ctx, () => { ctx.moveTo(96, cy); ctx.lineTo(122, cy); ctx.moveTo(111, cy - 11); ctx.lineTo(122, cy); ctx.lineTo(111, cy + 11); ctx.stroke(); }, '#bdc1c6');
  icon(ctx, () => { ctx.arc(170, cy, 12, -Math.PI * 0.35, Math.PI * 1.45); ctx.stroke(); ctx.beginPath(); ctx.moveTo(176, cy - 17); ctx.lineTo(182, cy - 9); ctx.lineTo(173, cy - 6); ctx.stroke(); });
  ctx.fillStyle = '#eef1f6'; round(ctx, 214, by + 14, 1966, BAR.tool - 28, (BAR.tool - 28) / 2); ctx.fill();
  // page info: two little sliders
  icon(ctx, () => {
    ctx.moveTo(244, cy - 7); ctx.lineTo(268, cy - 7); ctx.moveTo(244, cy + 7); ctx.lineTo(268, cy + 7); ctx.stroke();
    ctx.beginPath(); ctx.arc(252, cy - 7, 4.5, 0, Math.PI * 2); ctx.fillStyle = '#eef1f6'; ctx.fill(); ctx.stroke();
    ctx.beginPath(); ctx.arc(261, cy + 7, 4.5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  }, '#474b50', 2.6);
  ctx.fillStyle = '#1f1f1f'; ctx.font = `400 26px ${SANS}`; ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
  ctx.fillText(SHED_URL, 292, cy + 1);
  // bookmark star, profile, menu
  icon(ctx, () => {
    for (let i = 0; i < 10; i++) { const a = -Math.PI / 2 + i * Math.PI / 5, rr = i % 2 ? 6 : 14; const px = 2140 + Math.cos(a) * rr, py = cy + 1 + Math.sin(a) * rr; if (i) ctx.lineTo(px, py); else ctx.moveTo(px, py); }
    ctx.closePath(); ctx.stroke();
  }, '#5f6368', 2.6);
  ctx.fillStyle = '#f0dccd'; ctx.beginPath(); ctx.arc(2240, cy, 20, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#8a4b33'; ctx.font = `600 21px ${MONO}`; ctx.textAlign = 'center'; ctx.fillText('J', 2240, cy + 1); ctx.textAlign = 'left';
  [-11, 0, 11].forEach(d => { ctx.fillStyle = '#5f6368'; ctx.beginPath(); ctx.arc(2318, cy + d, 3.2, 0, Math.PI * 2); ctx.fill(); });
  ctx.fillStyle = '#dadce0'; ctx.fillRect(0, PAGE_Y - 2, Wd, 2);
  ctx.drawImage(page, 0, PAGE_Y);
};

// The whole browser display for each Shed page, painted once per capture.
const framed = new WeakMap<HTMLImageElement, HTMLCanvasElement>();
const browserFrame = (page: HTMLImageElement, favicon: HTMLImageElement) => {
  let c = framed.get(page);
  if (!c) {
    c = document.createElement('canvas');
    c.width = 2400; c.height = 1500;
    paintBrowser(c.getContext('2d')!, page, favicon);
    framed.set(page, c);
  }
  return c;
};

/** The captured Shed screens (public/teaser/*.png) and the tab icon, loaded by name. */
export type Shots = Record<string, HTMLImageElement>;
const PAGES: Record<Exclude<ScreenKind, 'chaos'>, string> = {home: 'd-home', web: 'd-web', talk: 'd-home-talk', compare: 'd-compare', factoryTeam: 'd-factory-team', factoryRun: 'd-factory-run', devices: 'd-devices', compose: 'd-compose'};

/** Paints the laptop display for frame f: the terminals, then Shed open in a browser tab (the real captured pages). */
export const paintScreen = (ctx: CanvasRenderingContext2D, f: number, mode: ScreenMode, shots: Shots) => {
  const Wd = 2400, Hd = 1500;
  if (mode.kind === 'chaos' || mode.swap < 1) paintChaos(ctx, f);
  if (mode.kind === 'chaos') return;
  const page = browserFrame(shots[PAGES[mode.kind]], shots.favicon);
  if (mode.swap < 1) {
    // pixel dissolve, Shed's own building blocks
    const B = 60, cols = Wd / B, rows = Hd / B;
    for (let by = 0; by < rows; by++) for (let bx = 0; bx < cols; bx++) {
      const r = hash(bx, by, 99) * 0.75 + (bx / cols) * 0.25;
      if (r < mode.swap) ctx.drawImage(page, bx * B, by * B, B, B, bx * B, by * B, B, B);
      else if (r < mode.swap + 0.06) { ctx.fillStyle = '#7ee2c0'; ctx.fillRect(bx * B, by * B, B, B); }
    }
    return;
  }
  ctx.drawImage(page, 0, 0);
  // the message sent from the phone appears in the same conversation on the Mac
  if (mode.sent > 0) { ctx.globalAlpha = mode.sent; ctx.drawImage(browserFrame(shots['d-web-sent'], shots.favicon), 0, 0); ctx.globalAlpha = 1; }
};

// ---------- phone display ----------
export const PHONE_W = 1170, PHONE_H = 2532;
const SB = 132; // status bar height
// The captures are 390x844 at 3x; they are drawn a little smaller, below the status bar.
const PS = (PHONE_H - SB) / PHONE_H, PX = (PHONE_W - PHONE_W * PS) / 2;
const onPhone = (cssX: number, cssY: number) => ({x: PX + cssX * 3 * PS, y: SB + cssY * 3 * PS});
type Box = {x: number; y: number; w: number; h: number};
const tapOf = (shot: string, name: string) => (SHOTS as Record<string, {taps: Record<string, Box>}>)[shot].taps[name];

const statusBar = (ctx: CanvasRenderingContext2D, ink: string) => {
  ctx.fillStyle = ink; ctx.font = `600 50px ${SANS}`; ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
  ctx.fillText('10:02', 110, 72);
  ctx.fillStyle = '#000'; round(ctx, PHONE_W / 2 - 185, 22, 370, 104, 52); ctx.fill();
  ctx.fillStyle = ink;
  [0, 1, 2, 3].forEach(i => ctx.fillRect(842 + i * 18, 84 - i * 9 - 18, 12, 18 + i * 9));
  round(ctx, 940, 52, 92, 42, 12); ctx.lineWidth = 4; ctx.strokeStyle = ink; ctx.stroke();
  round(ctx, 946, 58, 70, 30, 7); ctx.fill();
  ctx.fillRect(1036, 66, 6, 14);
};

const paintShot = (ctx: CanvasRenderingContext2D, img: HTMLImageElement) => {
  // the app's own header colour behind the status bar; side margins continue the image's edge colours
  ctx.drawImage(img, 0, 0, 1, 1, 0, 0, PHONE_W, SB);
  ctx.drawImage(img, 0, 0, 1, PHONE_H, 0, SB, PX + 1, PHONE_H - SB);
  ctx.drawImage(img, PHONE_W - 1, 0, 1, PHONE_H, PHONE_W - PX - 1, SB, PX + 1, PHONE_H - SB);
  ctx.drawImage(img, PX, SB, PHONE_W - PX * 2, PHONE_H - SB);
  statusBar(ctx, '#1d1b18');
};

// Typing: the finished screen is drawn, and what has not been typed yet is painted over with the field's own colour.
// The lines of text are found in the capture itself (rows and columns that differ from the field's background).
type Ink = {bg: string; lines: {y0: number; y1: number; x0: number; x1: number}[]};
const inkCache = new Map<string, Ink>();
const inkOf = (img: HTMLImageElement, key: string, box: Box): Ink => {
  const hit = inkCache.get(key);
  if (hit) return hit;
  // inset past the field's border: a little at the sides (text starts close to it), more at the rounded top and bottom
  const px = 2, py = 6, x = Math.round((box.x - box.w / 2 + px) * 3), y = Math.round((box.y - box.h / 2 + py) * 3);
  const w = Math.round((box.w - px * 2) * 3), h = Math.round((box.h - py * 2) * 3);
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const cx = c.getContext('2d', {willReadFrequently: true})!;
  cx.drawImage(img, x, y, w, h, 0, 0, w, h);
  const d = cx.getImageData(0, 0, w, h).data;
  const counts = new Map<number, number>();
  for (let i = 0; i < d.length; i += 4) { const k = (d[i] >> 3) << 10 | (d[i + 1] >> 3) << 5 | d[i + 2] >> 3; counts.set(k, (counts.get(k) ?? 0) + 1); }
  const bgKey = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
  // the field's colour: the average of the pixels in the most common colour bin
  let br = 0, bgG = 0, bb = 0, n = 0;
  for (let i = 0; i < d.length; i += 4) if (((d[i] >> 3) << 10 | (d[i + 1] >> 3) << 5 | d[i + 2] >> 3) === bgKey) { br += d[i]; bgG += d[i + 1]; bb += d[i + 2]; n++; }
  br = Math.round(br / n); bgG = Math.round(bgG / n); bb = Math.round(bb / n);
  const inkAt = (i: number) => Math.abs(d[i] - br) + Math.abs(d[i + 1] - bgG) + Math.abs(d[i + 2] - bb) > 90;
  const lines: Ink['lines'] = [];
  let cur: Ink['lines'][number] | null = null, gap = 0;
  for (let r = 0; r < h; r++) {
    let x0 = -1, x1 = -1;
    for (let q = 0; q < w; q++) if (inkAt((r * w + q) * 4)) { if (x0 < 0) x0 = q; x1 = q; }
    if (x0 >= 0) {
      if (cur && gap < 8) { cur.y1 = r; cur.x0 = Math.min(cur.x0, x0); cur.x1 = Math.max(cur.x1, x1); }
      else { cur = {y0: r, y1: r, x0, x1}; lines.push(cur); }
      gap = 0;
    } else gap++;
  }
  const ink = {bg: `rgb(${br},${bgG},${bb})`, lines: lines.map(l => ({y0: l.y0 + y, y1: l.y1 + y, x0: l.x0 + x, x1: l.x1 + x}))};
  inkCache.set(key, ink);
  return ink;
};
const typing = (ctx: CanvasRenderingContext2D, f: number, img: HTMLImageElement, key: string, box: Box, t: number, caret = '#b4543a') => {
  paintShot(ctx, img);
  const ink = inkOf(img, key, box);
  const total = ink.lines.reduce((sum, l) => sum + l.x1 - l.x0, 0);
  let left = total * clamp01(t), caretAt: {x: number; y0: number; y1: number} | null = null;
  const toPhone = (ix: number, iy: number) => ({x: PX + ix * PS, y: SB + iy * PS});
  ctx.fillStyle = ink.bg;
  for (const l of ink.lines) {
    const shown = Math.max(0, Math.min(l.x1 - l.x0, left));
    left -= shown;
    const a = toPhone(l.x0 + shown, l.y0 - 6), b = toPhone(l.x1 + 6, l.y1 + 6);
    if (l.x0 + shown < l.x1) ctx.fillRect(a.x, a.y, b.x - a.x, b.y - a.y);
    if (!caretAt && (shown < l.x1 - l.x0 || l === ink.lines[ink.lines.length - 1])) caretAt = {x: a.x + 2, y0: a.y + 4, y1: b.y - 4};
  }
  if (caretAt && Math.floor(f / 8) % 2 === 0) { ctx.fillStyle = caret; ctx.fillRect(caretAt.x, caretAt.y0, 5, caretAt.y1 - caretAt.y0); }
};

// A fingertip presses, then a ring spreads out.
const tapRing = (ctx: CanvasRenderingContext2D, f: number, at: number, x: number, y: number, ink = '#ffffff') => {
  if (f < at - 10 || f >= at + 22) return;
  const press = smooth(ramp(f, at - 10, at)), ring = smooth(ramp(f, at, at + 20));
  ctx.save();
  if (f < at + 4) { ctx.globalAlpha = 0.35 * press; ctx.fillStyle = ink; ctx.beginPath(); ctx.arc(x, y, 70 - press * 16, 0, Math.PI * 2); ctx.fill(); }
  if (f >= at) { ctx.globalAlpha = 0.7 * (1 - ring); ctx.lineWidth = 10; ctx.strokeStyle = ink; ctx.beginPath(); ctx.arc(x, y, 50 + ring * 150, 0, Math.PI * 2); ctx.stroke(); }
  ctx.restore();
};
const tapOn = (ctx: CanvasRenderingContext2D, f: number, at: number, shot: string, name: string) => {
  const b = tapOf(shot, name), p = onPhone(b.x, b.y);
  tapRing(ctx, f, at, p.x, p.y, '#3a3632');
};

// ---------- sharing a post from another app (generic dark social app, the system share sheet, the Shortcut) ----------
const wrap = (ctx: CanvasRenderingContext2D, text: string, width: number) => {
  const out: string[] = [];
  let line = '';
  for (const word of text.split(' ')) {
    const next = line ? `${line} ${word}` : word;
    if (ctx.measureText(next).width > width && line) { out.push(line); line = word; } else line = next;
  }
  return [...out, line];
};
const glyph = (ctx: CanvasRenderingContext2D, draw: () => void, color: string, lw = 7) => {
  ctx.save(); ctx.strokeStyle = color; ctx.fillStyle = color; ctx.lineWidth = lw; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.beginPath(); draw(); ctx.restore();
};
const SHARE_ICON = {x: 1050, y: 1700};

const paintPost = (ctx: CanvasRenderingContext2D, f: number) => {
  ctx.fillStyle = '#0c0c0e'; ctx.fillRect(0, 0, PHONE_W, PHONE_H);
  statusBar(ctx, '#f2f2f2');
  glyph(ctx, () => { ctx.moveTo(84, 182); ctx.lineTo(60, 210); ctx.lineTo(84, 238); ctx.stroke(); }, '#f2f2f2');
  ctx.fillStyle = '#f2f2f2'; ctx.font = `600 46px ${SANS}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText('Post', PHONE_W / 2, 210);
  ctx.fillStyle = '#222225'; ctx.fillRect(0, 280, PHONE_W, 2);
  const av = ctx.createLinearGradient(58, 318, 162, 422); av.addColorStop(0, '#ff8a5c'); av.addColorStop(1, '#a259ff');
  ctx.fillStyle = av; ctx.beginPath(); ctx.arc(110, 370, 52, 0, Math.PI * 2); ctx.fill();
  ctx.textAlign = 'left'; ctx.fillStyle = '#f2f2f2'; ctx.font = `600 44px ${SANS}`; ctx.fillText('Motion Lab', 190, 350);
  ctx.fillStyle = '#8b8b90'; ctx.font = `400 36px ${SANS}`; ctx.fillText('@motionlab · 2h', 190, 400);
  ctx.fillStyle = '#f2f2f2'; round(ctx, 900, 340, 210, 64, 32); ctx.fill();
  ctx.fillStyle = '#0c0c0e'; ctx.font = `600 34px ${SANS}`; ctx.textAlign = 'center'; ctx.fillText('Follow', 1005, 373);
  ctx.textAlign = 'left'; ctx.fillStyle = '#ececec'; ctx.font = `400 42px ${SANS}`;
  ctx.fillText('This hero animation is just CSS and one SVG.', 60, 486); ctx.fillText('Steal it.', 60, 542);
  // the post's video: a looping landing-page hero
  ctx.save(); round(ctx, 40, 600, 1090, 1020, 36); ctx.clip();
  const bg = ctx.createLinearGradient(40, 600, 1130, 1620); bg.addColorStop(0, '#1a1240'); bg.addColorStop(1, '#3d1546');
  ctx.fillStyle = bg; ctx.fillRect(40, 600, 1090, 1020);
  [[0.0, '#ff9a62', 260], [2.1, '#b46bff', 220], [4.2, '#4dd6c0', 180]].forEach(([ph, col, r], i) => {
    const x = 640 + Math.sin(f * 0.035 + (ph as number)) * 300, y = 1050 + Math.cos(f * 0.028 + (ph as number) * 1.3) * 260;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r as number); g.addColorStop(0, `${col}cc`); g.addColorStop(1, `${col}00`);
    ctx.fillStyle = g; ctx.fillRect(40, 600, 1090, 1020);
    void i;
  });
  ctx.fillStyle = 'rgba(255,255,255,0.85)'; ctx.font = `700 34px ${SANS}`; ctx.fillText('RISE', 100, 680);
  ['Menu', 'Visit', 'Order'].forEach((m, i) => { ctx.fillStyle = 'rgba(255,255,255,0.6)'; ctx.font = `400 30px ${SANS}`; ctx.fillText(m, 760 + i * 120, 680); });
  ctx.fillStyle = '#fff3e2'; ctx.font = `700 118px ${SANS}`; ctx.fillText('Bake', 100, 1000); ctx.fillText('something', 100, 1120); ctx.fillText('good.', 100, 1240);
  ctx.fillStyle = '#ff9a62'; round(ctx, 100, 1320, 330, 84, 42); ctx.fill();
  ctx.fillStyle = '#1a1240'; ctx.font = `600 34px ${SANS}`; ctx.fillText('Order ahead', 140, 1364);
  const p = (f % 240) / 240;
  ctx.fillStyle = 'rgba(255,255,255,0.25)'; ctx.fillRect(80, 1580, 1010, 8);
  ctx.fillStyle = '#ffffff'; ctx.fillRect(80, 1580, 1010 * p, 8);
  ctx.restore();
  // actions
  const y = SHARE_ICON.y;
  glyph(ctx, () => { ctx.moveTo(100, y + 22); ctx.bezierCurveTo(40, y - 20, 70, y - 50, 100, y - 22); ctx.bezierCurveTo(130, y - 50, 160, y - 20, 100, y + 22); ctx.stroke(); }, '#a0a0a5', 6);
  glyph(ctx, () => { ctx.roundRect(300, y - 28, 64, 50, 18); ctx.stroke(); }, '#a0a0a5', 6);
  glyph(ctx, () => { ctx.moveTo(540, y - 14); ctx.lineTo(590, y - 14); ctx.lineTo(590, y + 16); ctx.moveTo(578, y - 26); ctx.lineTo(590, y - 14); ctx.lineTo(602, y - 26); ctx.stroke(); }, '#a0a0a5', 6);
  ctx.fillStyle = '#a0a0a5'; ctx.font = `400 34px ${SANS}`; ctx.textBaseline = 'middle';
  ctx.fillText('12.4K', 150, y); ctx.fillText('318', 384, y); ctx.fillText('1.1K', 624, y);
  glyph(ctx, () => { const x = SHARE_ICON.x; ctx.moveTo(x - 26, y - 4); ctx.lineTo(x - 26, y + 30); ctx.lineTo(x + 26, y + 30); ctx.lineTo(x + 26, y - 4); ctx.moveTo(x, y + 10); ctx.lineTo(x, y - 36); ctx.moveTo(x - 16, y - 22); ctx.lineTo(x, y - 38); ctx.lineTo(x + 16, y - 22); ctx.stroke(); }, '#a0a0a5', 6);
  ctx.fillStyle = '#222225'; ctx.fillRect(0, 1790, PHONE_W, 2);
  for (let i = 0; i < 3; i++) {
    const ry = 1880 + i * 220;
    ctx.fillStyle = '#26262a'; ctx.beginPath(); ctx.arc(110, ry, 44, 0, Math.PI * 2); ctx.fill();
    round(ctx, 180, ry - 34, 260 + i * 60, 28, 14); ctx.fill();
    ctx.fillStyle = '#1c1c1f'; round(ctx, 180, ry + 12, 760 - i * 90, 26, 13); ctx.fill();
    round(ctx, 180, ry + 52, 520 + i * 40, 26, 13); ctx.fill();
  }
};

const SHEET_TOP = 1130, SEND_ROW = {x: 585, y: SHEET_TOP + 560 + 130 + 65};
const paintSheet = (ctx: CanvasRenderingContext2D, f: number, favicon: HTMLImageElement) => {
  const top = mix(PHONE_H, SHEET_TOP, easeOut(ramp(f, T.sheet, T.sheet + 10)));
  ctx.fillStyle = `rgba(0,0,0,${0.4 * ramp(f, T.sheet, T.sheet + 8)})`; ctx.fillRect(0, 0, PHONE_W, PHONE_H);
  ctx.fillStyle = '#1c1c1e'; round(ctx, 0, top, PHONE_W, PHONE_H - top + 60, 48); ctx.fill();
  const th = ctx.createLinearGradient(60, top + 60, 210, top + 210); th.addColorStop(0, '#1a1240'); th.addColorStop(1, '#ff9a62');
  ctx.fillStyle = th; round(ctx, 60, top + 60, 150, 150, 24); ctx.fill();
  ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
  ctx.fillStyle = '#ffffff'; ctx.font = `600 38px ${SANS}`; ctx.fillText('This hero animation is just CSS…', 240, top + 110);
  ctx.fillStyle = '#8e8e93'; ctx.font = `400 34px ${SANS}`; ctx.fillText('Motion Lab · Post', 240, top + 162);
  ctx.fillStyle = '#2c2c2e'; ctx.beginPath(); ctx.arc(1070, top + 110, 40, 0, Math.PI * 2); ctx.fill();
  glyph(ctx, () => { ctx.moveTo(1056, top + 96); ctx.lineTo(1084, top + 124); ctx.moveTo(1084, top + 96); ctx.lineTo(1056, top + 124); ctx.stroke(); }, '#a0a0a5', 5);
  ctx.fillStyle = '#2c2c2e'; ctx.fillRect(0, top + 250, PHONE_W, 2);
  const apps: [string, string][] = [['Messages', '#34c759'], ['Mail', '#0a84ff'], ['Notes', '#ffd60a'], ['More', '#48484a']];
  apps.forEach(([name, col], i) => {
    const x = 80 + i * 260;
    ctx.fillStyle = col; round(ctx, x, top + 300, 150, 150, 36); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.92)';
    if (i === 0) { round(ctx, x + 35, top + 345, 80, 56, 26); ctx.fill(); }
    if (i === 1) { glyph(ctx, () => { ctx.rect(x + 35, top + 345, 80, 58); ctx.moveTo(x + 35, top + 345); ctx.lineTo(x + 75, top + 380); ctx.lineTo(x + 115, top + 345); ctx.stroke(); }, '#ffffff', 6); }
    if (i === 2) { ctx.fillStyle = '#5a4a00'; [0, 1, 2].forEach(k => ctx.fillRect(x + 35, top + 345 + k * 22, 80 - k * 16, 8)); }
    if (i === 3) { ctx.fillStyle = '#ffffff'; [0, 1, 2].forEach(k => { ctx.beginPath(); ctx.arc(x + 45 + k * 30, top + 375, 8, 0, Math.PI * 2); ctx.fill(); }); }
    ctx.fillStyle = '#e5e5ea'; ctx.font = `400 30px ${SANS}`; ctx.textAlign = 'center'; ctx.fillText(name, x + 75, top + 490); ctx.textAlign = 'left';
  });
  const gy = top + 560;
  ctx.fillStyle = '#2c2c2e'; round(ctx, 40, gy, 1090, 390, 30); ctx.fill();
  const pressed = f >= T.sendTap - 6 && f < T.ask;
  if (pressed) { ctx.save(); round(ctx, 40, gy, 1090, 390, 30); ctx.clip(); ctx.fillStyle = '#48484a'; ctx.fillRect(40, gy + 130, 1090, 130); ctx.restore(); }
  ['Copy', 'Send to Shed', 'Add to Reading List'].forEach((label, i) => {
    const ry = gy + 65 + i * 130;
    ctx.fillStyle = '#ffffff'; ctx.font = `${i === 1 ? 600 : 400} 42px ${SANS}`; ctx.fillText(label, 90, ry);
    if (i) { ctx.fillStyle = '#3a3a3c'; ctx.fillRect(90, gy + i * 130, 1040, 2); }
    if (i === 1) { ctx.save(); round(ctx, 1010, ry - 38, 76, 76, 18); ctx.clip(); ctx.imageSmoothingEnabled = false; ctx.drawImage(favicon, 1010, ry - 38, 76, 76); ctx.restore(); }
    if (i === 0) glyph(ctx, () => { ctx.roundRect(1020, ry - 30, 40, 48, 8); ctx.moveTo(1036, ry - 40); ctx.lineTo(1070, ry - 40); ctx.lineTo(1070, ry + 6); ctx.stroke(); }, '#e5e5ea', 5);
    if (i === 2) glyph(ctx, () => { ctx.arc(1030, ry, 16, 0, Math.PI * 2); ctx.moveTo(1082, ry); ctx.arc(1066, ry, 16, 0, Math.PI * 2); ctx.moveTo(1046, ry); ctx.lineTo(1050, ry); ctx.stroke(); }, '#e5e5ea', 5);
  });
};

const NOTE = 'Build our homepage hero like this';
const DONE = {x: 795, y: 1395};
const paintAsk = (ctx: CanvasRenderingContext2D, f: number, favicon: HTMLImageElement) => {
  const a = smooth(ramp(f, T.ask, T.ask + 6)), out = 1 - smooth(ramp(f, T.doneTap + 2, T.doneTap + 7));
  ctx.save();
  ctx.globalAlpha = out;
  ctx.fillStyle = `rgba(0,0,0,${0.45 * a})`; ctx.fillRect(0, 0, PHONE_W, PHONE_H);
  ctx.globalAlpha = a * out;
  const s = mix(1.12, 1, easeOut(ramp(f, T.ask, T.ask + 7)));
  ctx.translate(585, 1180); ctx.scale(s, s); ctx.translate(-585, -1180);
  ctx.fillStyle = 'rgba(44,44,46,0.98)'; round(ctx, 165, 880, 840, 600, 40); ctx.fill();
  ctx.save(); round(ctx, 537, 912, 96, 96, 22); ctx.clip(); ctx.imageSmoothingEnabled = false; ctx.drawImage(favicon, 537, 912, 96, 96); ctx.restore();
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillStyle = '#ffffff'; ctx.font = `600 44px ${SANS}`; ctx.fillText('Send to Shed', 585, 1060);
  ctx.fillStyle = '#c7c7cc'; ctx.font = `400 36px ${SANS}`; ctx.fillText('What should Shed do with it?', 585, 1115);
  ctx.fillStyle = '#1c1c1e'; round(ctx, 215, 1165, 740, 96, 18); ctx.fill();
  ctx.strokeStyle = '#48484a'; ctx.lineWidth = 3; ctx.stroke();
  const n = Math.round(NOTE.length * ramp(f, T.noteFrom, T.noteTo)), typed = NOTE.slice(0, n);
  ctx.textAlign = 'left'; ctx.fillStyle = '#ffffff'; ctx.font = `400 38px ${SANS}`; ctx.fillText(typed, 245, 1214);
  if (Math.floor(f / 8) % 2 === 0 || f < T.noteTo) { ctx.fillStyle = '#0a84ff'; ctx.fillRect(248 + ctx.measureText(typed).width, 1190, 4, 48); }
  ctx.fillStyle = '#48484a'; ctx.fillRect(165, 1310, 840, 2); ctx.fillRect(584, 1310, 2, 170);
  if (f >= T.doneTap - 5 && f < T.doneTap + 2) { ctx.fillStyle = '#3a3a3c'; ctx.fillRect(586, 1312, 419, 168); }
  ctx.textAlign = 'center'; ctx.fillStyle = '#0a84ff';
  ctx.font = `400 42px ${SANS}`; ctx.fillText('Cancel', 375, DONE.y);
  ctx.font = `600 42px ${SANS}`; ctx.fillText('Done', DONE.x, DONE.y);
  ctx.restore();
  ctx.textAlign = 'left';
};

const REPLY = "Got it. Fetching the link, then an agent gets to work. I'll ping you when it's done.";
const paintBanner = (ctx: CanvasRenderingContext2D, f: number, favicon: HTMLImageElement) => {
  const y = mix(-340, 58, easeOut(ramp(f, T.banner, T.banner + 10)));
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.5)'; ctx.shadowBlur = 40;
  ctx.fillStyle = 'rgba(40,40,43,0.97)'; round(ctx, 30, y, 1110, 300, 54); ctx.fill();
  ctx.restore();
  ctx.save(); round(ctx, 70, y + 48, 100, 100, 24); ctx.clip(); ctx.imageSmoothingEnabled = false; ctx.drawImage(favicon, 70, y + 48, 100, 100); ctx.restore();
  ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
  ctx.fillStyle = '#ffffff'; ctx.font = `600 38px ${SANS}`; ctx.fillText('Send to Shed', 200, y + 82);
  ctx.fillStyle = '#8e8e93'; ctx.font = `400 32px ${SANS}`; ctx.textAlign = 'right'; ctx.fillText('now', 1090, y + 82); ctx.textAlign = 'left';
  ctx.fillStyle = '#e5e5ea'; ctx.font = `400 36px ${SANS}`;
  wrap(ctx, REPLY, 880).forEach((line, i) => ctx.fillText(line, 200, y + 140 + i * 48));
};

const paintShare = (ctx: CanvasRenderingContext2D, f: number, favicon: HTMLImageElement) => {
  paintPost(ctx, f);
  tapRing(ctx, f, T.shareTap, SHARE_ICON.x, SHARE_ICON.y);
  if (f >= T.sheet && f < T.ask) { paintSheet(ctx, f, favicon); tapRing(ctx, f, T.sendTap, SEND_ROW.x, SEND_ROW.y); }
  if (f >= T.ask && f < T.doneTap + 8) { paintAsk(ctx, f, favicon); tapRing(ctx, f, T.doneTap, DONE.x, DONE.y); }
  if (f >= T.banner) paintBanner(ctx, f, favicon);
};

// Voice mode: rings breathe out of the orb while it listens.
const orbRings = (ctx: CanvasRenderingContext2D, f: number) => {
  const b = tapOf('p-voice', 'orb'), c = onPhone(b.x, b.y), r0 = b.w / 2 * 3 * PS;
  ctx.save();
  for (let k = 0; k < 2; k++) {
    const t = ((f + k * 12) % 24) / 24;
    ctx.globalAlpha = 0.45 * (1 - t); ctx.strokeStyle = '#e0835c'; ctx.lineWidth = 8;
    ctx.beginPath(); ctx.arc(c.x, c.y, r0 * (1 + t * 0.55), 0, Math.PI * 2); ctx.stroke();
  }
  ctx.restore();
};

/** Paints the phone display for frame f: every phone moment of the film, in order. */
export const paintPhone = (ctx: CanvasRenderingContext2D, f: number, shots: Shots) => {
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, PHONE_W, PHONE_H);
  if (f < T.wake || f >= T.s9) return;
  const shot = (name: string) => paintShot(ctx, shots[name]);
  if (f < T.askForm) {
    shot(f < T.approved ? 'p-asking' : 'p-approved');
    tapOn(ctx, f, T.tap, 'p-asking', 'yes');
    // waking up: the display fades in
    const wake = smooth(ramp(f, T.wake, T.wake + 10));
    if (wake < 1) { ctx.fillStyle = `rgba(0,0,0,${1 - wake})`; ctx.fillRect(0, 0, PHONE_W, PHONE_H); }
  } else if (f < T.handoff) {
    shot(f < T.askPicked ? 'p-ask-form' : f < T.askConfirmed ? 'p-ask-form-picked' : 'p-ask-form-done');
    tapOn(ctx, f, T.askPickTap, 'p-ask-form', 'pick');
    tapOn(ctx, f, T.askConfirmTap, 'p-ask-form-picked', 'confirm');
  } else if (f < T.share) {
    shot(f < T.handoffReady ? 'p-handoff-limit' : f < T.handoffDone ? 'p-handoff-ready' : 'p-handoff-done');
    tapOn(ctx, f, T.handoffRouteTap, 'p-handoff-limit', 'route');
    tapOn(ctx, f, T.handoffSendTap, 'p-handoff-ready', 'send');
  } else if (f < T.devices) {
    paintShare(ctx, f, shots.favicon);
  } else if (f < T.start) {
    if (f < T.devType) shot('p-web');
    else if (f < T.devSent) typing(ctx, f, shots['p-web-typed'], 'p-web-typed', tapOf('p-web-typed', 'text'), ramp(f, T.devType, T.devTypeTo));
    else shot('p-web-sent');
    tapOn(ctx, f, T.devSend, 'p-web-typed', 'send');
  } else if (f < T.voice) {
    if (f < T.startType) shot('p-home');
    else if (f < T.startSent) typing(ctx, f, shots['p-typed'], 'p-typed', tapOf('p-typed', 'text'), ramp(f, T.startType, T.startTypeTo));
    else shot('p-sent');
    tapOn(ctx, f, T.startSend, 'p-typed', 'send');
  } else if (f < T.review) {
    if (f < T.voiceFrom) shot('p-voice-empty');
    else typing(ctx, f, shots['p-voice'], 'p-voice', tapOf('p-voice', 'text'), ramp(f, T.voiceFrom, T.voiceTo), '#e0835c');
    orbRings(ctx, f);
  } else if (f < T.factories) {
    shot(f < T.shipped ? 'p-changes' : 'p-shipped');
    tapOn(ctx, f, T.shipTap, 'p-changes', 'ship');
  } else if (f < T.switchDev) {
    shot('p-home');
  } else if (f < T.rapid) {
    shot(f < T.switched ? 'p-switch' : 'p-switched');
    tapOn(ctx, f, T.switchTap, 'p-switch', 'send');
  } else if (f < T.rapid3) shot('p-checkpoints');
  else if (f < T.rapid4) shot('p-files-preview');
  else shot('p-model');
};
