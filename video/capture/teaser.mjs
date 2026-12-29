// Captures every Shed screen the "Meet Shed" teaser shows, from the real app with the demo data, into public/teaser/.
// Desktop screens are sized to the page area of the teaser's browser tab (1600x864 at 1.5x); phone screens are an
// iPhone (390x844 at 3x). Tap targets go to public/teaser/shots.json.
// Run: node video/capture/teaser.mjs   (Shed must be running on 127.0.0.1:4378; PLAYWRIGHT=<path to playwright's
// index.mjs> if it is not in the usual place)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { harnesses, modelConfig } from '../../server/models.js';

// The built-in model lists, read against an empty home folder so nothing from this Mac appears.
const blankHome = fs.mkdtempSync(path.join(os.tmpdir(), 'shed-demo-home-'));
const models = Object.fromEntries(harnesses.map(h => [h, modelConfig(h, {}, blankHome)]));
models.codex = { models:[{ id:'gpt-6-sol', label:'gpt-6-sol', description:'Strong reasoning for larger changes.', enabled:true }, { id:'gpt-6-mini', label:'gpt-6-mini', description:'Fast everyday edits.', enabled:true }], defaultModel:'' };
process.env.SHED_MODELS = JSON.stringify(models);
const { demo } = await import('./demo-data.mjs');
const { bakeryPng, mock } = await import('./mock.mjs');
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
let pw;
try { pw = await import(process.env.PLAYWRIGHT || '/tmp/shed-pw/node_modules/playwright-core/index.mjs'); }
catch { pw = await import('playwright-core'); }
const { chromium } = pw;

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(here, '..', 'public', 'teaser');
fs.mkdirSync(out, { recursive:true });
const BASE = process.env.SHED_BASE || 'http://127.0.0.1:4378';
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const shots = {};

const browser = await chromium.launch({ executablePath: fs.existsSync(CHROME) ? CHROME : undefined });
const landingPng = await bakeryPng(browser);
const fresh = () => demo.state();

async function box(page, selector) {
  const b = await page.locator(selector).first().boundingBox();
  return b ? { x:Math.round(b.x + b.width / 2), y:Math.round(b.y + b.height / 2), w:Math.round(b.width), h:Math.round(b.height) } : null;
}
async function shot(page, name, taps = {}) {
  await page.screenshot({ path:path.join(out, `${name}.png`) });
  shots[name] = { file:`teaser/${name}.png`, ...page.viewportSize(), taps };
  console.log('captured', name);
}
async function open(page, url, ms = 2600) { await page.goto(BASE + url); await wait(ms); }
const session = id => '/?session=' + encodeURIComponent(id);
const FOLLOWUP = 'Also lazy-load the product images';

// ---------- phone ----------
{
  const state = fresh();
  const ctx = await browser.newContext({ viewport:{ width:390, height:844 }, deviceScaleFactor:3, isMobile:true, hasTouch:true });
  const page = await ctx.newPage();
  await mock(page, state, landingPng);
  page.on('pageerror', e => console.error('page error:', e.message));

  // start a new session from the phone
  await open(page, '/');
  await shot(page, 'p-home', { input:await box(page, '#phone-message-input') });
  await page.locator('#phone-message-input').click();
  await page.locator('#phone-message-input').pressSequentially('Add Apple Pay to the checkout', { delay:20 });
  await wait(400);
  await shot(page, 'p-typed', { send:await box(page, '#phone-message button[type=submit]'), text:await box(page, '#phone-message-input') });
  await page.locator('#phone-message button[type=submit]').click(); await wait(2200);
  await shot(page, 'p-sent');

  // an agent asks for your OK — right inside the chat itself (no Terminal tab needed)
  await open(page, session('claude:mobile'), 2400);
  await page.waitForSelector('#ask-card:not(.hidden) [data-ask-option="0"]', { timeout: 6000 });
  await wait(300);
  await shot(page, 'p-asking', { yes:await box(page, '#ask-card [data-ask-option="0"]') });
  await page.locator('#ask-card [data-ask-option="0"]').click();
  await wait(800);
  await open(page, session('claude:mobile'), 1800);
  await shot(page, 'p-approved');

  // selecting multiple-choice options & checkboxes right inside the chat
  await open(page, session('antigravity:ui'), 2400);
  await page.waitForSelector('#ask-card:not(.hidden) [data-ask-pick="1"]', { timeout: 6000 });
  await wait(300);
  await shot(page, 'p-ask-form', { pick:await box(page, '#ask-card [data-ask-pick="1"]'), confirm:await box(page, '#ask-card .send-button') });
  await page.locator('#ask-card [data-ask-pick="1"]').click();
  await wait(300);
  await shot(page, 'p-ask-form-picked', { confirm:await box(page, '#ask-card .send-button') });
  await page.locator('#ask-card .send-button').click();
  await wait(800);
  await open(page, session('antigravity:ui'), 1800);
  await shot(page, 'p-ask-form-done');

  // hit a usage limit mid-chat -> hand off to Codex with full transcript & git diff
  await open(page, session('claude:h5-billing'), 2200);
  await wait(300);
  await shot(page, 'p-handoff-limit', { route:await box(page, '#followup-route') });
  await page.selectOption('#followup-route', 'codex'); await wait(400);
  await page.locator('#followup-prompt').click();
  await page.locator('#followup-prompt').fill('Continue the webhook tests and fix any edge cases');
  await page.locator('#followup-prompt').dispatchEvent('input');
  await wait(1200);
  await shot(page, 'p-handoff-ready', { send:await box(page, '#followup-send') });
  await open(page, session('codex:billing-handoff'), 2000);
  await shot(page, 'p-handoff-done');

  // the same session the Mac is showing, continued from the phone
  await open(page, session('claude:web'));
  await shot(page, 'p-web');
  await page.locator('#followup-prompt').click();
  await page.locator('#followup-prompt').pressSequentially(FOLLOWUP, { delay:20 });
  await wait(400);
  await shot(page, 'p-web-typed', { send:await box(page, '#followup-send'), text:await box(page, '#followup-prompt') });
  state.extra['claude:web'] = [{ role:'user', text:FOLLOWUP, at:new Date().toISOString() }];
  await open(page, session('claude:web'));
  await shot(page, 'p-web-sent');

  // voice mode, hands-free
  await page.locator('#drawer-voice-btn').click(); await wait(800);
  await page.evaluate(() => {
    const t = document.querySelector('#global-toast');
    if (t) { try { t.hidePopover?.(); } catch {} t.classList.add('hidden'); t.textContent = ''; }
    document.querySelector('#voice-orb').dataset.state = 'listening';
    document.querySelector('#voice-status').textContent = 'Listening…';
  });
  await wait(400);
  const voiceTaps = { orb:await box(page, '#voice-orb'), text:await box(page, '#voice-transcript') };
  await shot(page, 'p-voice-empty', voiceTaps);
  await page.evaluate(() => {
    const t = document.querySelector('#global-toast');
    if (t) { try { t.hidePopover?.(); } catch {} t.classList.add('hidden'); t.textContent = ''; }
    document.querySelector('#voice-transcript').value = 'Run the checkout tests and tell me what failed';
  });
  await wait(300);
  await shot(page, 'p-voice', voiceTaps);

  // review the diff, then ship the pull request
  await open(page, session('claude:mobile'), 2200);
  await page.locator('#drawer-tabs [data-pane=changes]').click(); await wait(1800);
  await page.locator('.change-row[data-path="tests/login.test.js"] .change-main').click(); await wait(1200);
  await shot(page, 'p-changes', { ship:await box(page, '[data-git="ship"]') });
  await page.locator('[data-diff-scope="checkpoints"]').click(); await wait(1200);
  await shot(page, 'p-checkpoints');
  state.shipped = true;
  await open(page, session('claude:mobile'), 2200);
  await page.locator('#drawer-tabs [data-pane=changes]').click(); await wait(2500);
  await shot(page, 'p-shipped');

  // files an agent made, with a preview
  await open(page, session('claude:bakery'), 2800);
  await page.locator('#drawer-tabs [data-pane=files]').click(); await wait(1500);
  await page.locator('[data-preview="1"]').click(); await wait(1200);
  await shot(page, 'p-files-preview');

  // any harness, any model, skip permissions
  await open(page, '/', 2200);
  await page.selectOption('#phone-harness', 'antigravity'); await wait(300);
  await page.selectOption('#phone-perms', 'skip'); await wait(300);
  await page.evaluate(() => {
    const pm = document.querySelector('#phone-model');
    if (pm) pm.style.maxWidth = '92px';
    const ph = document.querySelector('#phone-harness');
    if (ph) ph.style.maxWidth = '122px';
    const perms = document.querySelector('#phone-perms');
    if (perms) perms.scrollIntoView({ inline:'end', block:'nearest' });
  }); await wait(150);
  await page.locator('#phone-message-input').pressSequentially('Review the payment flow for edge cases', { delay:10 });
  await wait(300);
  await shot(page, 'p-model');

  // switch device mid-conversation ("On mac" -> "On laptop")
  await open(page, session('claude:bakery'), 2400);
  await page.waitForFunction(() => document.querySelectorAll('#followup-device option').length > 1, null, { timeout: 6000 });
  await page.selectOption('#followup-device', 'laptop'); await wait(500);
  await page.locator('#switch-note').scrollIntoViewIfNeeded().catch(() => {}); await wait(300);
  await shot(page, 'p-switch', { send:await box(page, '#followup-send') });
  await open(page, '/', 2400);
  await page.locator('[data-device-pick="laptop"]').first().click(); await wait(600);
  await page.locator('button[data-session="laptop:claude:bakery"]').first().click(); await wait(1600);
  await shot(page, 'p-switched');
  await ctx.close();
}

// ---------- the Mac, in a browser tab ----------
{
  const state = fresh();
  const ctx = await browser.newContext({ viewport:{ width:1600, height:864 }, deviceScaleFactor:1.5 });
  const page = await ctx.newPage();
  await mock(page, state, landingPng);
  page.on('pageerror', e => console.error('page error:', e.message));

  await open(page, '/', 2800);
  await shot(page, 'd-home');
  await page.locator('#session-talk').scrollIntoViewIfNeeded(); await page.evaluate(() => window.scrollBy(0, 200)); await wait(800);
  await shot(page, 'd-home-talk');

  await open(page, session('codex:api'), 2800);
  await shot(page, 'd-drawer');

  await open(page, session('claude:web'), 2800);
  await shot(page, 'd-web');
  state.extra['claude:web'] = [{ role:'user', text:FOLLOWUP, at:new Date().toISOString() }];
  await wait(6500); // the drawer refreshes on its own, as it does when a phone sends a message
  await shot(page, 'd-web-sent');

  await open(page, '/', 2800);
  await page.locator('[data-compare="cmp1"]').click(); await wait(1500);
  await shot(page, 'd-compare');

  await open(page, '/', 2800);
  await page.locator('[data-composer-mode="compare"]').click(); await wait(300);
  await page.locator('[data-run-mode="plan"]').first().click(); await wait(300);
  await page.locator('#prompt').click();
  await page.locator('#prompt').pressSequentially('Add a dark mode to the dashboard', { delay:10 });
  await page.evaluate(() => document.querySelector('#prompt').scrollIntoView({ block:'center' })); await wait(800);
  await shot(page, 'd-compose');

  // Software Factories: Team setup across Mac & laptop, then live Mission Control run
  await open(page, '/?view=factories', 2400);
  await page.locator('[data-act="edit-factory"][data-id="fac-release"]').click(); await wait(1200);
  await shot(page, 'd-factory-team');
  await open(page, '/?view=factories', 2000);
  await page.locator('#factories-root [data-open-factory-run="run-release-1"]').first().click(); await wait(1400);
  await shot(page, 'd-factory-run');

  // Devices over Tailscale (Mac + Windows laptop + folder link)
  await open(page, '/?view=devices', 2400);
  await shot(page, 'd-devices');
  await ctx.close();
}

await browser.close();
fs.writeFileSync(path.join(out, 'shots.json'), JSON.stringify(shots, null, 2));
console.log('wrote', Object.keys(shots).length, 'shots');
