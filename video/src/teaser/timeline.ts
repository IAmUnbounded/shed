// Timing, camera shots and character states for the Shed launch film (a 65-second, music-only teaser in the
// style of a 3D product reveal: a laptop on a dark desk, a voxel mascot, real screens, a run through every feature,
// a pixel logo at the end).
// Everything is a pure function of the frame, so any frame renders the same on its own.

export type V3 = [number, number, number];

// The music runs at 114.29 bpm: one beat is 15.75 frames and one bar (four beats) is 63 frames = 2.1 s,
// so cuts and hits land on beats. The drop is bar 5 (frame 315 = 10.5 s); from bar 10 (frame 630) each bar or two
// shows one feature; the logo is bar 33 (frame 2079 = 69.3 s). scripts/launch-music.py uses the same frames.
export const BEAT = 15.75;
export const T = {
  whip: 112, s2: 132, land: 158, s3: 221, drop: 315, s5: 378, swap: 394, hop1: 410, s6: 441,
  // approve an edit right inside the chat (AskCard, no Terminal tab needed)
  s7: 520, wake: 524, tap: 567, approved: 572,
  // select options & checkboxes directly inside the chat (multi-select AskCard)
  askForm: 630, askPickTap: 668, askPicked: 673, askConfirmTap: 710, askConfirmed: 715,
  // hit a usage limit mid-chat -> switch harness (Hand off to Codex with full transcript & git diff)
  handoff: 756, handoffRouteTap: 794, handoffReady: 799, handoffSendTap: 842, handoffDone: 848,
  // share a post from another app: tap share, pick Send to Shed, say what to do, the Shortcut answers
  share: 882, shareTap: 894, sheet: 898, sendTap: 920, ask: 926, noteFrom: 934, noteTo: 962, doneTap: 970, banner: 976,
  // the same session on the phone and the Mac: type on the phone, it lands on the Mac
  devices: 1008, devType: 1020, devTypeTo: 1054, devSend: 1062, devSent: 1066, devCut: 1071, macSent: 1078,
  // a new session from the phone
  start: 1134, startType: 1139, startTypeTo: 1160, startSend: 1166, startSent: 1170,
  voice: 1197, voiceFrom: 1206, voiceTo: 1244,
  talk: 1260,
  review: 1323, shipTap: 1392, shipped: 1398,
  compare: 1449,
  factories: 1512, factoriesRun: 1575,
  mesh: 1638,
  switchDev: 1701, switchTap: 1750, switched: 1756,
  rapid: 1827, rapid2: 1859, rapid3: 1890, rapid4: 1922,
  s9: 1953, turn: 1963, happy: 1977, hop2: 1987,
  logo: 2079, end: 2214,
};

/** The numbered feature captions: [first frame, last frame, text]. */
export const CAPTIONS: [number, number, string][] = [
  [T.s6 + 8, T.s7, 'Every coding agent in one tab'],
  [T.s7 + 10, T.askForm, 'Approve edits right in the chat'],
  [T.askForm + 6, T.handoff, 'Select options & checkboxes in chat'],
  [T.handoff + 6, T.share, 'Hit a limit? Switch agent mid-chat'],
  [T.share + 6, T.devices, 'Share from any app to start a session'],
  [T.devices + 6, T.start, 'One session, on every device'],
  [T.start + 6, T.voice, 'Start new sessions from anywhere'],
  [T.voice + 6, T.talk, 'Talk to it, hands-free'],
  [T.talk + 6, T.review, 'Agents ask each other for help'],
  [T.review + 6, T.compare, 'Review the diff, ship the PR'],
  [T.compare + 6, T.factories, 'Race agents side by side'],
  [T.factories + 6, T.mesh, 'Software Factories across devices'],
  [T.mesh + 6, T.switchDev, 'Private Tailscale HTTPS & device mesh'],
  [T.switchDev + 6, T.rapid, 'Switch device mid-conversation'],
  [T.rapid + 3, T.rapid2, 'Checkpoints and rewind'],
  [T.rapid2 + 3, T.rapid3, 'Plan first, then build'],
  [T.rapid3 + 3, T.rapid4, 'Files, in-app viewer & downloads'],
  [T.rapid4 + 3, T.s9, 'Pick any agent, model, skip prompts'],
];

export const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
export const ramp = (f: number, a: number, b: number) => clamp01((f - a) / (b - a));
export const smooth = (t: number) => { const x = clamp01(t); return x * x * (3 - 2 * x); };
export const inOut = (t: number) => { const x = clamp01(t); return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2; };
export const easeOut = (t: number) => 1 - Math.pow(1 - clamp01(t), 3);
export const easeIn = (t: number) => Math.pow(clamp01(t), 3);
export const mix = (a: number, b: number, t: number) => a + (b - a) * t;
export const mix3 = (a: V3, b: V3, t: number): V3 => [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)];
export const add3 = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
// A damped spring from 0 to 1 that overshoots a little, like a head turning and settling.
export const springy = (t: number) => { const x = Math.max(0, t); return x >= 3 ? 1 : 1 - Math.exp(-5 * x) * Math.cos(8 * x); };

// ---------- the laptop (14-inch, dimensions in metres; the desk top is y = 0) ----------
export const LAP = {W: 0.312, D: 0.221, baseH: 0.0155, lidH: 0.205, lidT: 0.0055, tilt: 0.3, dispW: 0.296, dispH: 0.185, chin: 0.0115};
export const HINGE: V3 = [0, LAP.baseH, -LAP.D / 2 + 0.006];
const UP: V3 = [0, Math.cos(LAP.tilt), -Math.sin(LAP.tilt)];
const NRM: V3 = [0, Math.sin(LAP.tilt), Math.cos(LAP.tilt)];
/** A point on the laptop display: u 0..1 left to right, v 0..1 top to bottom, `off` metres out from the glass. */
export const screenPoint = (u: number, v: number, off = 0): V3 => {
  const ly = LAP.chin + (1 - v) * LAP.dispH;
  const lz = LAP.lidT / 2 + off;
  return [HINGE[0] + (u - 0.5) * LAP.dispW, HINGE[1] + UP[1] * ly + NRM[1] * lz, HINGE[2] + UP[2] * ly + NRM[2] * lz];
};

// ---------- the phone, lying on the desk to the right of the laptop ----------
export const PH = {pos: [0.262, 0, 0.078] as V3, yaw: -0.32, W: 0.0715, L: 0.147, H: 0.0078, sw: 0.0662, sl: 0.1432};
/** A point on the phone screen: u 0..1 left to right, v 0..1 top (away from the viewer) to bottom. */
export const phonePoint = (u: number, v: number, off = 0): V3 => {
  const x = (u - 0.5) * PH.sw, z = (v - 0.5) * PH.sl, y = PH.H + 0.0003 + off;
  const c = Math.cos(PH.yaw), s = Math.sin(PH.yaw);
  return [PH.pos[0] + x * c + z * s, y, PH.pos[2] - x * s + z * c];
};

// ---------- camera shots ----------
export type Cam = {pos: V3; look: V3; fov: number; focus: V3; range: number; bokeh: number};

const handheld = (f: number, amt = 1): V3 => [
  Math.sin(f * 0.051 + 1.3) * 0.0016 * amt + Math.sin(f * 0.13) * 0.0005 * amt,
  Math.sin(f * 0.067 + 0.4) * 0.0012 * amt,
  Math.sin(f * 0.043 + 2.1) * 0.0012 * amt,
];

export const camAt = (f: number): Cam => {
  // S1: slow orbit around the laptop; the screen is a wall of terminals. Ends in a whip that blurs out.
  if (f < T.s2) {
    const t = ramp(f, 0, T.whip), w = easeIn(ramp(f, T.whip, T.s2));
    const th = mix(0.6, 0.8, inOut(t)) + w * 0.55, R = mix(0.8, 0.73, t), h = mix(0.25, 0.225, t);
    const pos = add3([Math.sin(th) * R, h, Math.cos(th) * R], handheld(f));
    return {pos, look: [mix(0.0, -0.02, t) - w * 0.08, 0.085, -0.035], fov: 27, focus: mix3(screenPoint(0.5, 0.45), [0, 0.1, -2.5], w), range: 0.22, bokeh: mix(3, 9, w)};
  }
  // S2: low on the desk; the mascot drops in front of the laptop. Racks focus in from the whip blur.
  if (f < T.s3) {
    const t = ramp(f, T.s2, T.s3), r = smooth(ramp(f, T.s2, T.s2 + 20));
    const pos = add3(mix3([0.31, 0.072, 0.63], [0.235, 0.066, 0.6], inOut(t)), handheld(f));
    return {pos, look: mix3([0.02, 0.062, 0.25], [0.03, 0.058, 0.26], t), fov: 30, focus: mix3([-0.2, 0.1, -0.6], [0.04, 0.05, 0.3], r), range: 0.05, bokeh: mix(8, 4.5, r)};
  }
  // S3: push in on the one terminal that has been waiting for an answer; the mascot watches from the palm rest.
  if (f < T.drop) {
    const t = inOut(ramp(f, T.s3, T.drop));
    const look = mix3(screenPoint(0.73, 0.72), screenPoint(0.71, 0.74), t);
    const pos = add3(mix3(screenPoint(0.6, 0.64, 0.4), screenPoint(0.63, 0.68, 0.27), t), add3([0.05, 0.02, 0], handheld(f, 0.7)));
    return {pos, look, fov: 26, focus: look, range: 0.045, bokeh: 4};
  }
  // S4 (the drop): close on the mascot's face as its eyes switch on and it turns to camera.
  if (f < T.s5) {
    const t = inOut(ramp(f, T.drop, T.s5));
    const pos = add3(mix3([0.06, 0.076, 0.625], [0.045, 0.07, 0.59], t), handheld(f, 0.8));
    return {pos, look: [0, 0.062, 0.3], fov: 30, focus: [0, 0.05, 0.345], range: 0.04, bokeh: 5};
  }
  // S5: wide; the mascot in the left foreground, the laptop screen switches to Shed and lights the room.
  if (f < T.s6) {
    const t = inOut(ramp(f, T.s5, T.s6));
    const pos = add3(mix3([-0.43, 0.135, 0.72], [-0.38, 0.126, 0.69], t), handheld(f));
    return {pos, look: mix3([-0.03, 0.082, -0.02], [-0.02, 0.08, -0.03], t), fov: 30, focus: screenPoint(0.42, 0.45), range: 0.12, bokeh: 3.5};
  }
  // S6: macro pan along the Live sessions cards, rising to the browser's address bar (localhost:4378) and ending on
  // the card that needs your OK.
  if (f < T.s7) {
    const t = inOut(ramp(f, T.s6, T.s7));
    const look = mix3(screenPoint(0.8, 0.42), screenPoint(0.26, 0.27), t);
    const pos = add3(add3(look, mix3([0.045, 0.045, 0.16], [0.05, 0.05, 0.182], t)), handheld(f, 0.5));
    return {pos, look, fov: 26, focus: look, range: 0.03, bokeh: 3.5};
  }
  // S7: the phone on the desk lights up; you tap Yes right inside the chat.
  if (f < T.askForm) {
    const t = inOut(ramp(f, T.s7, T.askForm));
    const look = phonePoint(0.5, mix(0.54, 0.66, t));
    const pos = add3(add3(look, mix3([0.05, 0.25, 0.17], [0.042, 0.222, 0.15], t)), handheld(f, 0.6));
    return {pos, look, fov: 28, focus: look, range: 0.06, bokeh: 4};
  }
  // In-chat multi-select form: tick options and tap Confirm right inside the chat.
  if (f < T.handoff) return phoneShot(f, T.askForm, T.handoff, [0.5, 0.56], [0.5, 0.64], [0, 0.21, 0.115], [0, 0.195, 0.105]);
  // Mid-chat harness handoff when usage limits fill up: switch Claude -> Codex right inside the chat.
  if (f < T.share) return phoneShot(f, T.handoff, T.share, [0.5, 0.58], [0.5, 0.5], [0, 0.215, 0.118], [0, 0.2, 0.108]);
  // From here on, one shot per feature. Phone close-ups look down at the phone on the desk; laptop close-ups glide
  // over the browser.
  // sharing: the camera follows the action from the share button to the sheet, the question, then the reply banner
  if (f < T.devices) {
    const v = f < T.ask ? mix(0.52, 0.6, smooth(ramp(f, T.sheet, T.sheet + 12)))
      : f < T.banner - 4 ? mix(0.6, 0.46, smooth(ramp(f, T.ask - 2, T.ask + 10)))
      : mix(0.46, 0.3, smooth(ramp(f, T.banner - 4, T.banner + 10)));
    const look = phonePoint(0.5, v);
    const off = mix3([0, 0.225, 0.125], [0, 0.205, 0.112], inOut(ramp(f, T.share, T.devices)));
    return {pos: add3(add3(look, onPhoneAxes(off)), handheld(f, 0.5)), look, fov: 28, focus: look, range: 0.05, bokeh: 4};
  }
  // the same session on two devices: typed and sent on the phone, then, on the next bar, it lands on the Mac
  if (f < T.devCut) return phoneShot(f, T.devices, T.devCut, [0.5, 0.66], [0.5, 0.7], [0, 0.2, 0.11], [0, 0.19, 0.105]);
  if (f < T.start) return screenShot(f, T.devCut, T.start, [0.78, 0.6], [0.8, 0.62], [0.03, 0.045, 0.17]);
  if (f < T.voice) return phoneShot(f, T.start, T.voice, [0.5, 0.72], [0.5, 0.76], [0, 0.2, 0.11], [0, 0.19, 0.1]);
  if (f < T.talk) return phoneShot(f, T.voice, T.talk, [0.5, 0.42], [0.5, 0.45], [0, 0.2, 0.11], [0, 0.185, 0.1]);
  if (f < T.review) return screenShot(f, T.talk, T.review, [0.3, 0.6], [0.62, 0.68], [-0.04, 0.045, 0.17]);
  // down the diff to Ship PR; after the tap, up to the pull request and its checks
  if (f < T.compare) {
    const v = f < T.shipped ? mix(0.42, 0.8, inOut(ramp(f, T.review, T.shipTap - 4))) : mix(0.8, 0.26, inOut(ramp(f, T.shipped, T.shipped + 16)));
    const look = phonePoint(0.5, v);
    return {pos: add3(add3(look, onPhoneAxes([0, 0.2, 0.11])), handheld(f, 0.5)), look, fov: 28, focus: look, range: 0.05, bokeh: 4};
  }
  if (f < T.factories) return screenShot(f, T.compare, T.factories, [0.5, 0.56], [0.8, 0.58], [0.04, 0.045, 0.2]);
  if (f < T.factoriesRun) return clearScreenShot(f, T.factories, T.factoriesRun, [0.54, 0.44], [0.57, 0.47], 0.34, 0.31);
  if (f < T.mesh) return clearScreenShot(f, T.factoriesRun, T.mesh, [0.55, 0.48], [0.58, 0.51], 0.36, 0.33);
  if (f < T.switchDev) return clearScreenShot(f, T.mesh, T.switchDev, [0.52, 0.48], [0.55, 0.53], 0.34, 0.31);
  if (f < T.rapid) return phoneShot(f, T.switchDev, T.rapid, [0.5, 0.72], [0.5, 0.58], [0, 0.21, 0.115], [0, 0.195, 0.105]);
  if (f < T.rapid2) return phoneShot(f, T.rapid, T.rapid2, [0.5, 0.52], [0.5, 0.56], [0, 0.2, 0.11], [0, 0.19, 0.1]);
  if (f < T.rapid3) return screenShot(f, T.rapid2, T.rapid3, [0.33, 0.56], [0.38, 0.6], [0.05, 0.05, 0.17]);
  if (f < T.rapid4) return phoneShot(f, T.rapid3, T.rapid4, [0.5, 0.42], [0.5, 0.46], [0, 0.2, 0.11], [0, 0.19, 0.1]);
  if (f < T.s9) return phoneShot(f, T.rapid4, T.s9, [0.5, 0.78], [0.5, 0.8], [0, 0.2, 0.115], [0, 0.19, 0.11]);
  // S9: wide, laptop left, mascot right; it turns to camera and smiles.
  const t = inOut(ramp(f, T.s9, T.logo));
  const pos = add3(mix3([0.0, 0.125, 0.86], [0, 0.118, 0.8], t), handheld(f));
  return {pos, look: mix3([0, 0.072, 0.04], [0, 0.07, 0.05], t), fov: 29, focus: [0.225, 0.05, 0.25], range: 0.16, bokeh: 3};
};

/** An offset given along the phone's own axes (x across it, y up, z towards its bottom edge), in world space. */
const onPhoneAxes = ([x, y, z]: V3): V3 => {
  const c = Math.cos(PH.yaw), s = Math.sin(PH.yaw);
  return [x * c + z * s, y, -x * s + z * c];
};
/** A close-up on the phone screen, upright in frame: `uv` is where on the screen it looks, `off` where the camera
 *  sits from there, along the phone's axes. */
const phoneShot = (f: number, a: number, b: number, uv0: [number, number], uv1: [number, number], off0: V3, off1: V3): Cam => {
  const t = inOut(ramp(f, a, b));
  const look = phonePoint(mix(uv0[0], uv1[0], t), mix(uv0[1], uv1[1], t));
  return {pos: add3(add3(look, onPhoneAxes(mix3(off0, off1, t))), handheld(f, 0.5)), look, fov: 28, focus: look, range: 0.05, bokeh: 4};
};
/** A close-up gliding over the laptop display from `uv0` to `uv1`. */
const screenShot = (f: number, a: number, b: number, uv0: [number, number], uv1: [number, number], off: V3): Cam => {
  const t = inOut(ramp(f, a, b));
  const look = mix3(screenPoint(uv0[0], uv0[1]), screenPoint(uv1[0], uv1[1]), t);
  return {pos: add3(add3(look, off), handheld(f, 0.5)), look, fov: 27, focus: look, range: 0.035, bokeh: 3.5};
};
/** A crisp, perpendicular front-on view of wide laptop dashboards (Factories, Devices) with deep focus so every card is razor-sharp. */
const clearScreenShot = (f: number, a: number, b: number, uv0: [number, number], uv1: [number, number], dist0: number, dist1: number): Cam => {
  const t = inOut(ramp(f, a, b));
  const u = mix(uv0[0], uv1[0], t), v = mix(uv0[1], uv1[1], t), d = mix(dist0, dist1, t);
  const look = screenPoint(u, v, 0);
  const pos = add3(screenPoint(u, v, d), handheld(f, 0.3));
  return {pos, look, fov: 28, focus: look, range: 0.4, bokeh: 0.5};
};

// ---------- the mascot ----------
export type Mascot = {pos: V3; yaw: number; hop: number; sx: number; sy: number; scale: number; eyes: number; blink: number; happy: boolean; beacon: number; visible: boolean};
const M0: Mascot = {pos: [0, 0, 0], yaw: 0, hop: 0, sx: 1, sy: 1, scale: 1, eyes: 1, blink: 0, happy: false, beacon: 0, visible: true};

// A bounce: a little jump starting at `at`, with squash on take-off and landing.
const bounce = (f: number, at: number, height = 0.035, len = 14) => {
  const t = (f - at) / len;
  if (t < -0.25 || t > 1.5) return {hop: 0, sx: 1, sy: 1};
  if (t < 0) { const s = Math.sin((t / 0.25 + 1) * Math.PI) * 0.12; return {hop: 0, sx: 1 + s * 0.5, sy: 1 - s}; }
  if (t <= 1) { const y = 4 * t * (1 - t); return {hop: y * height, sx: 1 - y * 0.05, sy: 1 + y * 0.08}; }
  const s = Math.sin(((t - 1) / 0.5) * Math.PI) * 0.12;
  return {hop: 0, sx: 1 + s * 0.5, sy: 1 - s};
};
const blinkAt = (f: number, ...at: number[]) => Math.max(0, ...at.map(a => { const d = Math.abs(f - a); return d < 4 ? 1 - d / 4 : 0; }));
// The beacon on the antenna blinks on every other beat, then on every beat after the drop.
const beaconAt = (f: number) => {
  const period = f < T.drop ? BEAT * 2 : BEAT;
  const ph = (f % period) / period;
  return ph < 0.22 ? 1 - ph / 0.22 * 0.4 : 0.08;
};
// Before the drop the mascot is "asleep": dim eyes. At the drop they switch on with a flash.
const eyesAt = (f: number) => (f < T.drop ? 0.22 : 1 + Math.max(0, 1 - (f - T.drop) / 10) * 1.4);

export const mascotAt = (f: number): Mascot => {
  const base = {...M0, beacon: beaconAt(f), eyes: eyesAt(f)};
  if (f < T.s2) return {...base, visible: false};
  if (f < T.s3) {
    // drops in from above, lands with a squash, then turns to look at the laptop
    const fall = ramp(f, T.s2 + 4, T.land);
    const y = f < T.land ? (1 - fall * fall) * 0.3 : 0;
    const land = bounce(f, T.land - 0.01, 0.0, 1); // squash only
    const sq = f >= T.land ? Math.sin(clamp01((f - T.land) / 10) * Math.PI) * 0.16 * (1 - clamp01((f - T.land) / 14)) : 0;
    const yaw = mix(0.55, Math.PI - 0.45, smooth(ramp(f, T.land + 18, T.land + 38))) + Math.sin(f * 0.09) * 0.03;
    return {...base, pos: [0.04, 0, 0.3], hop: y, yaw, sx: land.sx * (1 + sq * 0.5), sy: land.sy * (1 - sq), blink: blinkAt(f, 200)};
  }
  if (f < T.drop) return {...base, pos: [-0.075, LAP.baseH, 0.072], scale: 0.8, yaw: Math.PI + 0.32 + Math.sin(f * 0.05) * 0.04};
  if (f < T.s5) {
    const yaw = mix(-1.35, 0, springy((f - T.drop) / 18 * 3 / 2.2)) + Math.sin((f - T.drop) * 0.07) * 0.03 * ramp(f, T.drop + 25, T.drop + 35);
    return {...base, pos: [0, 0, 0.3], yaw, blink: blinkAt(f, 352)};
  }
  if (f < T.s6) {
    const b = bounce(f, T.hop1, 0.03, 13);
    return {...base, pos: [-0.235, 0, 0.21], yaw: 2.25 + Math.sin(f * 0.06) * 0.04, ...b, blink: blinkAt(f, 430)};
  }
  if (f < T.s7) return {...base, pos: [-0.235, 0, 0.21], yaw: 2.25};
  if (f < T.share) return {...base, pos: [0.36, 0, -0.06], yaw: -0.75, blink: blinkAt(f, 590)};
  if (f < T.s9) return {...base, pos: [0.62, 0, -0.42], yaw: -0.75}; // off to the side during the feature run
  const yaw = mix(-1.55, -0.42, springy(Math.max(0, f - T.turn) / 14 * 3 / 2.4));
  const b = bounce(f, T.hop2, 0.04, 14);
  return {...base, pos: [0.215, 0, 0.255], yaw, ...b, happy: f >= T.happy, blink: f < T.happy ? blinkAt(f, T.turn + 4) : 0};
};

// ---------- what the screens show ----------
export type ScreenKind = 'chaos' | 'home' | 'web' | 'talk' | 'compare' | 'factoryTeam' | 'factoryRun' | 'devices' | 'compose';
export type ScreenMode = {kind: ScreenKind; swap: number; sent: number};
/** What the laptop shows: the terminals, then Shed's pages in a browser tab, following the feature run. */
export const screenAt = (f: number): ScreenMode => {
  const m = (kind: ScreenKind, swap = 1, sent = 0): ScreenMode => ({kind, swap, sent});
  if (f < T.swap) return m('chaos', 0);
  if (f < T.devices) return m('home', ramp(f, T.swap, T.swap + 12));
  if (f < T.talk) return m('web', 1, ramp(f, T.macSent, T.macSent + 4));
  if (f < T.compare) return m('talk');
  if (f < T.factories) return m('compare');
  if (f < T.factoriesRun) return m('factoryTeam');
  if (f < T.mesh) return m('factoryRun');
  if (f < T.rapid2) return m('devices');
  if (f < T.s9) return m('compose');
  return m('home');
};
/** Screen glow: cool and dim over the terminals, warm and bright once Shed is up. */
export const screenLightAt = (f: number) => {
  const k = screenAt(f).kind === 'chaos' ? 0 : smooth(ramp(f, T.swap, T.swap + 14));
  return {k, intensity: mix(1.0, 2.4, k)};
};
