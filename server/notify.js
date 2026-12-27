import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import webpush from 'web-push';

// Web Push: each phone that turns on notifications stores a subscription here; Shed signs pushes with its own VAPID keys.
const MAX_SUBSCRIPTIONS = 20;
let file = '';
let state = { keys:null, subscriptions:[] };

function isUnsafePushHost(hostname) {
  let host = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.ts.net')) return true;
  const mapped = host.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  if (mapped) host = mapped[1];
  const fam = net.isIP(host);
  if (fam === 4) {
    const [a, b] = host.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a >= 224;
  }
  if (fam === 6) return host === '::' || host === '::1' || /^(fc|fd|fe8|fe9|fea|feb|ff)/i.test(host);
  return false;
}

export function initPush(dataDir) {
  file = path.join(dataDir, 'push.json');
  try { state = { ...state, ...JSON.parse(fs.readFileSync(file, 'utf8')) }; } catch { /* first run */ }
  if (!state.keys) { state.keys = webpush.generateVAPIDKeys(); save(); }
  // Apple's push service rejects a localhost contact (403 BadJwtToken); the subject must be a real https or mailto address.
  webpush.setVapidDetails('https://github.com/IAmUnbounded/shed', state.keys.publicKey, state.keys.privateKey);
}
function save() {
  fs.mkdirSync(path.dirname(file), { recursive:true, mode:0o700 });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), { mode:0o600 });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, file);
}

export const pushPublicKey = () => state.keys.publicKey;
export const pushCount = () => state.subscriptions.length;
export const isSubscribed = endpoint => state.subscriptions.some(s => s.endpoint === endpoint);

export function subscribe(subscription, label = '') {
  const endpoint = subscription?.endpoint;
  const p256dh = subscription?.keys?.p256dh;
  const auth = subscription?.keys?.auth;
  if (typeof endpoint !== 'string' || typeof p256dh !== 'string' || typeof auth !== 'string' || !p256dh || !auth || p256dh.length > 256 || auth.length > 256 || endpoint.length > 2048) {
    throw new Error('That is not a valid push subscription.');
  }
  let parsed;
  try { parsed = new URL(endpoint); } catch { throw new Error('That is not a valid push subscription.'); }
  if (parsed.protocol !== 'https:' || isUnsafePushHost(parsed.hostname)) throw new Error('That push endpoint is not allowed.');
  state.subscriptions = state.subscriptions.filter(s => s.endpoint !== endpoint);
  state.subscriptions.push({ endpoint, keys:{ p256dh, auth }, label:String(label).slice(0, 80), createdAt:new Date().toISOString() });
  if (state.subscriptions.length > MAX_SUBSCRIPTIONS) state.subscriptions = state.subscriptions.slice(-MAX_SUBSCRIPTIONS);
  save();
}
export function unsubscribe(endpoint) {
  state.subscriptions = state.subscriptions.filter(s => s.endpoint !== endpoint);
  save();
}

// payload: { title, body, url, tag }. Subscriptions the push service reports as gone (404/410) are dropped.
export async function notify(payload, only = null) {
  const targets = only ? state.subscriptions.filter(s => s.endpoint === only) : state.subscriptions;
  const gone = [];
  let sent = 0;
  await Promise.all(targets.map(async sub => {
    try { await webpush.sendNotification(sub, JSON.stringify(payload), { TTL:3600, urgency:'high', timeout:10000 }); sent++; }
    catch (error) { if ([404, 410].includes(error.statusCode)) gone.push(sub.endpoint); else console.error(`Push failed: ${error.statusCode || ''} ${error.body || error.message}`); }
  }));
  if (gone.length) { state.subscriptions = state.subscriptions.filter(s => !gone.includes(s.endpoint)); save(); }
  return sent;
}
