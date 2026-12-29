#!/usr/bin/env python3
"""Music and sound design for the ShedLaunch film, synthesised from scratch (no samples, so no licensing).

114.29 bpm, A minor. One bar = 2.1 s = 63 video frames, so every cut and hit lands on a beat:
  0.0 - 10.5 s  intro: soft pad, clock-like ticks on eighth notes, a pluck arpeggio; a riser into the drop
  10.5 s        drop (the mascot's eyes switch on): impact, then kick, clap, hats, sidechained bass and pad
  21.0 s        the feature run: the groove carries on under one feature per bar or two
  39.9 s        breakdown (comparing agents): drums out, a filtered chord, a riser and a snare roll
  42.0 s        second impact: the four quick feature cuts, then the mascot's smile
  50.4 s        logo: drums stop, a final chord rings out with pixel blips as the letters appear
Sound effects sit on the picture: the mascot landing, the screen's pixel dissolve, the phone buzzing, taps,
keyboard clicks while text is typed, the share sheet, the Shortcut's notification, a message landing on the Mac,
the approval and pull-request chimes, the mascot's hops and a whoosh on each cut.
Frame numbers match T in src/teaser/timeline.ts.

Run: python3 video/scripts/launch-music.py   ->  video/public/audio/shed-launch.wav
"""
import os
import numpy as np
from scipy.io import wavfile
from scipy.signal import butter, fftconvolve, sosfilt

SR = 48000
DUR = 73.85
N = int(SR * DUR)
BEAT = 0.525
BAR = 4 * BEAT
FPS = 30
rng = np.random.default_rng(7)


def fr(frame):
    return frame / FPS


def midi(n):
    return 440.0 * 2 ** ((n - 69) / 12)


def tt(dur):
    return np.arange(int(dur * SR)) / SR


def filt(x, kind, fc, order=2):
    sos = butter(order, fc, kind, fs=SR, output="sos")
    return sosfilt(sos, x, axis=0)


def stereo(sig, pan=0.0):
    if sig.ndim == 2:
        return sig
    a = (pan + 1) * np.pi / 4
    return np.stack([sig * np.cos(a), sig * np.sin(a)], axis=1)


def add(bus, sig, t0, gain=1.0, pan=0.0):
    sig = stereo(sig, pan) * gain
    i0 = int(round(t0 * SR))
    if i0 < 0:
        sig, i0 = sig[-i0:], 0
    n = min(len(sig), N - i0)
    if n > 0:
        bus[i0:i0 + n] += sig[:n]


def env(n, a, r, hold=None):
    """Linear attack, sustain, linear release over n samples."""
    e = np.ones(n)
    na, nr = int(a * SR), int(r * SR)
    if na:
        e[:na] = np.linspace(0, 1, na)
    if nr:
        e[-nr:] *= np.linspace(1, 0, nr)
    return e


def saw(freq, dur, cents=0.0):
    ph = (freq * 2 ** (cents / 1200) * tt(dur) + rng.random()) % 1
    return 2 * ph - 1


def bus():
    return np.zeros((N, 2))


dry, wet, drums, bass = bus(), bus(), bus(), bus()

# ---------- chords ----------
AM, F, C, G = [57, 60, 64, 71], [53, 57, 60, 64], [52, 55, 60, 64], [55, 59, 62, 67]
ROOT = {id(AM): 33, id(F): 29, id(C): 36, id(G): 31}


def pad(chord, t0, dur, cutoff, gain, a=0.5, r=0.7):
    for n in chord:
        for cents, pan in ((-9, -0.6), (0, 0.0), (8, 0.6)):
            v = saw(midi(n), dur + r, cents)
            v = filt(v, "low", cutoff, 2) * env(len(v), a, r)
            add(wet, v, t0, gain * 0.07, pan)


# intro: Am Am F (G under the riser); from the drop (bar 5) to the logo (bar 33) Am F C G, with a breakdown on G in
# bar 28
BREAK = 28
pad(AM, 0.0, 2 * BAR, 700, 0.55, a=1.6)
pad(F, 2 * BAR, BAR, 760, 0.55)
pad(AM, 3 * BAR, BAR, 800, 0.6)
pad(G, 4 * BAR, BAR - 0.18, 900, 0.65, r=0.08)
prog = [AM, F, C, G] * 5 + [AM, F, C] + [G] + [AM, F, C, G]
for i, ch in enumerate(prog):
    if 5 + i == BREAK:
        pad(ch, (5 + i) * BAR, BAR - 0.15, 850, 0.8, a=0.4, r=0.1)
    else:
        pad(ch, 5 * BAR + i * BAR, BAR, 2200, 0.85, a=0.03, r=0.25)

# ---------- pluck arpeggio ----------
def pluck(freq, dur=0.5, bright=1.0):
    t = tt(dur)
    s = np.sin(2 * np.pi * freq * t) + 0.45 * bright * np.sin(4 * np.pi * freq * t) + 0.18 * bright * np.sin(6 * np.pi * freq * t)
    return s * np.exp(-t * 9) * np.minimum(1, t / 0.003)


arp = [0, 1, 2, 3, 2, 1, 2, 3]
for b in range(1, 33):  # bars 1..32
    ch = [AM, AM, F, AM, G][b] if b < 5 else prog[b - 5]
    for k in range(8):
        t0 = b * BAR + k * BEAT / 2
        if b == 4 and k >= 6:
            continue
        if b == BREAK and k % 2:
            continue
        n = ch[arp[k]] + 12
        gain = 0.07 if b < 5 else 0.1
        add(wet, pluck(midi(n), bright=0.6 if b < 5 else 1.0), t0, gain, pan=(-0.35 if k % 2 else 0.35))

# ---------- intro ticks: a clock on eighth notes, with a faint shimmer on the off-beats ----------
for k in range(int(10.3 / (BEAT / 2))):
    t0 = 0.26 + k * BEAT / 2
    t = tt(0.03)
    tick = np.sin(2 * np.pi * 7200 * t) * np.exp(-t / 0.005) * 0.6 + filt(rng.standard_normal(len(t)), "high", 6000) * np.exp(-t / 0.002) * 0.5
    add(dry, tick, t0, 0.05 if k % 2 == 0 else 0.03, pan=(0.25 if k % 2 else -0.25))
    if k % 2:
        sh = np.sin(2 * np.pi * 12000 * tt(0.08)) * np.exp(-tt(0.08) / 0.03)
        add(dry, sh, t0, 0.012)

# ---------- riser into the drop, a breath of silence, then the impact ----------
drop = 5 * BAR
rl = 2.0
t = tt(rl)
noise = rng.standard_normal(len(t))
lo = np.zeros_like(noise)
s = 0.0
for i, x in enumerate(noise):  # one-pole low-pass whose cutoff sweeps up
    fc = 300 * (8000 / 300) ** (i / len(noise))
    a = 1 - np.exp(-2 * np.pi * fc / SR)
    s += a * (x - s)
    lo[i] = s
riser = (lo - filt(lo, "low", 200)) * (t / rl) ** 2.2
riser += 0.25 * np.sin(2 * np.pi * np.cumsum(180 * (4 ** (t / rl))) / SR) * (t / rl) ** 3
riser *= env(len(t), 0, 0.03)
add(wet, riser, drop - rl - 0.12, 0.33)
add(dry, riser, drop - rl - 0.12, 0.25)

t = tt(2.4)
boom = np.sin(2 * np.pi * np.cumsum(32 + 40 * np.exp(-t * 3)) / SR) * np.exp(-t * 1.6)
add(dry, boom, drop, 0.55)
crash = filt(rng.standard_normal(len(t)), "high", 2500) * np.exp(-t * 2.2)
add(wet, crash, drop, 0.12)
add(dry, crash, drop, 0.07)

# ---------- the breakdown: a shorter riser into a second impact at bar 20 ----------
again = (BREAK + 1) * BAR
rl2 = BAR - 0.1
t = tt(rl2)
noise = rng.standard_normal(len(t))
lo = np.zeros_like(noise)
s = 0.0
for i, x in enumerate(noise):
    fc = 400 * (9000 / 400) ** (i / len(noise))
    a = 1 - np.exp(-2 * np.pi * fc / SR)
    s += a * (x - s)
    lo[i] = s
riser2 = (lo - filt(lo, "low", 250)) * (t / rl2) ** 2.4 * env(len(t), 0, 0.03)
add(wet, riser2, again - rl2 - 0.05, 0.3)
add(dry, riser2, again - rl2 - 0.05, 0.2)
t = tt(2.4)
add(dry, np.sin(2 * np.pi * np.cumsum(32 + 40 * np.exp(-t * 3)) / SR) * np.exp(-t * 1.8), again, 0.45)
crash2 = filt(rng.standard_normal(len(t)), "high", 2500) * np.exp(-t * 2.4)
add(wet, crash2, again, 0.1)
add(dry, crash2, again, 0.06)

# ---------- drums from the drop to the logo ----------
logo = fr(2079)


def kick():
    t = tt(0.42)
    f = 46 + 120 * np.exp(-t * 30)
    k = np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t * 7.5)
    k += filt(rng.standard_normal(len(t)), "high", 3000) * np.exp(-t * 500) * 0.25
    return k


def clap():
    t = tt(0.3)
    nz = filt(rng.standard_normal(len(t)), "band", [1100, 6000])
    e = np.zeros_like(t)
    for d in (0.0, 0.011, 0.022):
        e += (t >= d) * np.exp(-np.maximum(0, t - d) * (60 if d < 0.02 else 14))
    return nz * e * 0.7 + np.sin(2 * np.pi * 185 * t) * np.exp(-t * 30) * 0.3


def hat(length=0.06, decay=70):
    t = tt(length)
    return filt(rng.standard_normal(len(t)), "high", 7500) * np.exp(-t * decay)


kicks = []
b = drop
while b < logo - 0.01:
    bar_no = int((b + 0.001) // BAR)
    beat_no = int(round((b - drop) / BEAT))
    if bar_no == BREAK:
        # breakdown: only soft off-beat hats, then a snare roll that speeds up into the second impact
        add(drums, hat(0.05, 90), b + BEAT / 2, 0.07, pan=0.2)
        b += BEAT
        continue
    kicks.append(b)
    add(drums, kick(), b, 0.75)
    if beat_no % 2 == 1:
        add(drums, clap(), b, 0.3)
        add(wet, clap(), b, 0.08)
    add(drums, hat(), b + BEAT / 2, 0.16, pan=0.2)
    for q in (0.25, 0.75):
        add(drums, hat(0.04, 110), b + BEAT * q, 0.06, pan=-0.3)
    if bar_no in (BREAK + 1, BREAK + 2):  # the quick cuts: sixteenth hats on top
        for q in (0.125, 0.375, 0.625, 0.875):
            add(drums, hat(0.03, 140), b + BEAT * q, 0.035, pan=0.45)
    b += BEAT
roll0 = BREAK * BAR + 2 * BEAT
t_roll = roll0
while t_roll < again - 0.02:
    step = BEAT / 2 if t_roll < roll0 + BEAT else BEAT / 4 if t_roll < roll0 + 1.5 * BEAT else BEAT / 8
    add(drums, clap(), t_roll, 0.06 + 0.16 * (t_roll - roll0) / (again - roll0))
    t_roll += step

# sidechain: everything melodic ducks under each kick
duck = np.ones(N)
tN = np.arange(N) / SR
for k in kicks:
    i0 = int(k * SR)
    seg = tN[i0:i0 + int(0.4 * SR)] - k
    duck[i0:i0 + len(seg)] = np.minimum(duck[i0:i0 + len(seg)], 1 - 0.55 * np.exp(-seg / 0.11))

# ---------- bass: eighth-note pulses on the root ----------
for i, ch in enumerate(prog):
    if 5 + i == BREAK:
        continue
    root = midi(ROOT[id(ch)])
    for k in range(8):
        t0 = drop + i * BAR + k * BEAT / 2
        t = tt(BEAT / 2 - 0.01)
        v = np.sin(2 * np.pi * root * t) + 0.35 * np.sin(4 * np.pi * root * t) + 0.12 * filt(saw(root * 2, BEAT / 2 - 0.01), "low", 600)
        v *= env(len(t), 0.004, 0.03) * (0.75 + 0.25 * np.exp(-t * 8))
        add(bass, v, t0, 0.32)

# ---------- whooshes on the cuts ----------
def whoosh(dur=0.55, up=False):
    t = tt(dur)
    nz = rng.standard_normal(len(t))
    out = np.zeros_like(nz)
    s1 = s2 = 0.0
    for i, x in enumerate(nz):
        p = i / len(nz)
        fc = 400 * (6000 / 400) ** (p if up else 1 - p)
        a = 1 - np.exp(-2 * np.pi * fc / SR)
        s1 += a * (x - s1)
        s2 += a * (s1 - s2)
        out[i] = s1 - s2 * 0.6
    return out * np.sin(np.pi * t / dur) ** 2


for cut in (132, 221, 378, 441, 520, 630, 756, 882, 1008, 1071, 1134, 1197, 1260, 1323, 1449, 1512, 1575, 1638, 1701, 1953):
    add(wet, whoosh(), fr(cut) - 0.3, 0.14, pan=0.3)
    add(dry, whoosh(), fr(cut) - 0.3, 0.12, pan=-0.3)
for cut in (1859, 1890, 1922):  # the quick cuts: shorter, lighter
    add(dry, whoosh(0.32), fr(cut) - 0.18, 0.1, pan=0.4)
add(dry, whoosh(0.5, up=True), fr(112), 0.12)  # the whip at the end of the first shot

# ---------- sound effects ----------
def boop(f0, f1, dur=0.14):
    t = tt(dur)
    return np.sin(2 * np.pi * np.cumsum(f0 * (f1 / f0) ** (t / dur)) / SR) * np.exp(-t * 18) * np.minimum(1, t / 0.002)


def square(freq, dur):
    t = tt(dur)
    return np.sign(np.sin(2 * np.pi * freq * t)) * env(len(t), 0.002, 0.01)


# the mascot lands
add(dry, boop(520, 170), fr(158), 0.22)
add(dry, np.sin(2 * np.pi * 85 * tt(0.12)) * np.exp(-tt(0.12) * 30), fr(158), 0.35)
# the screen dissolves into Shed: chiptune arpeggio + glitch
for i, n in enumerate([81, 84, 88, 93, 96]):
    add(wet, filt(square(midi(n), 0.05), "low", 6000), fr(394) + i * 0.045, 0.05, pan=-0.4 + i * 0.2)
for i in range(10):
    g = filt(rng.standard_normal(int(0.012 * SR)), "band", [2000, 9000])
    add(dry, g, fr(394) + rng.random() * 0.4, 0.05, pan=rng.uniform(-0.6, 0.6))
# hops
add(dry, boop(260, 640, 0.16), fr(410), 0.16)
add(dry, boop(140, 90, 0.1), fr(423), 0.14)
add(dry, boop(260, 700, 0.16), fr(1987), 0.18)
add(dry, boop(140, 90, 0.1), fr(2001), 0.15)
# the phone buzzes on the desk
for d in (0.0, 0.2):
    t = tt(0.13)
    bz = filt(np.sign(np.sin(2 * np.pi * 155 * t)), "low", 900) * env(len(t), 0.01, 0.02)
    add(dry, bz, fr(524) + d, 0.12)
# the tap on Yes, then the approval chime
t = tt(0.03)
add(dry, np.sin(2 * np.pi * 2200 * t) * np.exp(-t * 300) + filt(rng.standard_normal(len(t)), "high", 4000) * np.exp(-t * 600) * 0.4, fr(567), 0.14)
for i, n in enumerate([88, 93]):
    t = tt(0.9)
    ch = (np.sin(2 * np.pi * midi(n) * t) + 0.2 * np.sin(6 * np.pi * midi(n) * t)) * np.exp(-t * 5)
    add(wet, ch, fr(572) + i * 0.09, 0.07)
    add(dry, ch, fr(572) + i * 0.09, 0.06)



def tap(at):
    t = tt(0.03)
    add(dry, np.sin(2 * np.pi * 2200 * t) * np.exp(-t * 300) + filt(rng.standard_normal(len(t)), "high", 4000) * np.exp(-t * 600) * 0.4, fr(at), 0.14)


def keys(a, b, chars):
    # soft keyboard clicks, one per character, a little uneven like real typing
    for i in range(chars):
        at = fr(a) + (fr(b) - fr(a)) * (i + rng.uniform(-0.3, 0.3)) / chars
        t = tt(0.012)
        add(dry, filt(rng.standard_normal(len(t)), "band", [2500, 9000]) * np.exp(-t * 500), at, 0.05, pan=rng.uniform(-0.2, 0.2))


def chime(at, notes, gain=1.0):
    for i, n in enumerate(notes):
        t = tt(0.9)
        ch = (np.sin(2 * np.pi * midi(n) * t) + 0.2 * np.sin(6 * np.pi * midi(n) * t)) * np.exp(-t * 5)
        add(wet, ch, fr(at) + i * 0.09, 0.07 * gain)
        add(dry, ch, fr(at) + i * 0.09, 0.06 * gain)


# in-chat multi-select form: tick option 2, tap Confirm, chime
tap(668)
add(dry, boop(580, 920, 0.08), fr(673), 0.09)
tap(710)
chime(715, [84, 88, 93], 0.85)
# mid-chat harness handoff when usage limits fill up: switch Claude -> Codex, send, chime
tap(794)
add(dry, boop(460, 780, 0.09), fr(799), 0.09)
tap(842)
chime(848, [81, 88, 93], 0.9)
# sharing: tap share, the sheet slides up, tap Send to Shed, the question pops up, typing, Done, the reply arrives
tap(894)
add(dry, whoosh(0.3), fr(898) - 0.05, 0.06, pan=-0.2)
tap(920)
add(dry, boop(420, 640, 0.1), fr(926), 0.08)
keys(934, 962, 33)
tap(970)
chime(976, [84, 91], 0.8)
# the same session on both devices: typing on the phone, send, then it lands on the Mac
keys(1020, 1054, 33)
tap(1062)
add(dry, boop(500, 1100, 0.12), fr(1066), 0.09)
add(dry, boop(880, 660, 0.09), fr(1078), 0.1)
add(dry, boop(1320, 990, 0.08), fr(1078) + 0.07, 0.07)
# a new session from the phone
keys(1139, 1160, 29)
tap(1166)
add(dry, boop(500, 1100, 0.12), fr(1170), 0.09)
# voice mode starts listening
chime(1200, [76, 83], 0.6)
# ship the pull request
tap(1392)
chime(1398, [88, 95, 100], 0.9)
# switch device mid-conversation
tap(1750)
chime(1756, [84, 91], 0.8)

# ---------- logo ----------
FIN = [45, 57, 64, 67, 71, 76]
for n in FIN:
    for cents, pan in ((-6, -0.5), (6, 0.5)):
        v = saw(midi(n), 4.4, cents)
        v = filt(v, "low", 1800, 2) * env(len(v), 0.02, 3.6) * np.exp(-tt(4.4) * 0.35)
        add(wet, v, logo, 0.05, pan)
    add(wet, pluck(midi(n + 12), 2.0), logo, 0.06)
t = tt(2.5)
add(dry, np.sin(2 * np.pi * np.cumsum(30 + 30 * np.exp(-t * 3)) / SR) * np.exp(-t * 1.8), logo, 0.4)
add(wet, filt(rng.standard_normal(len(t)), "high", 3000) * np.exp(-t * 2.4), logo, 0.07)
for i, n in enumerate([76, 79, 83, 88]):  # one blip per letter of the wordmark
    add(wet, filt(square(midi(n), 0.06), "low", 5000), fr(2079 + 16 + i * 4), 0.045, pan=-0.3 + i * 0.2)
    add(dry, filt(square(midi(n), 0.06), "low", 5000), fr(2079 + 16 + i * 4), 0.035, pan=-0.3 + i * 0.2)

# ---------- reverb (synthetic stereo hall) and mix ----------
irt = tt(2.6)
ir = np.stack([rng.standard_normal(len(irt)), rng.standard_normal(len(irt))], axis=1) * np.exp(-irt * 2.7)[:, None]
ir = filt(ir, "low", 6000)
ir[: int(0.012 * SR)] = 0
ir /= np.sqrt(np.sum(ir ** 2, axis=0, keepdims=True))
rev = np.stack([fftconvolve(wet[:, c], ir[:, c])[:N] for c in range(2)], axis=1)

melodic = (wet * 0.75 + rev * 0.55) * duck[:, None]
mix = melodic + dry + drums + bass * duck[:, None]
mix = filt(mix, "high", 28)
fade = np.ones(N)
fade[: int(0.08 * SR)] = np.linspace(0, 1, int(0.08 * SR))
f0 = int((DUR - 1.4) * SR)
fade[f0:] = np.linspace(1, 0, N - f0) ** 2
mix *= fade[:, None]
mix = np.tanh(mix * 1.3) / 1.3
mix *= 10 ** (-1 / 20) / np.max(np.abs(mix))

out = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "public", "audio", "shed-launch.wav")
os.makedirs(os.path.dirname(out), exist_ok=True)
wavfile.write(out, SR, (mix * 32767).astype(np.int16))
rms = 20 * np.log10(np.sqrt(np.mean(mix ** 2)) + 1e-9)
print(f"wrote {os.path.normpath(out)}  {DUR}s  rms {rms:.1f} dBFS")
for a, b_, name in ((0, 10.4, "intro"), (10.5, 50.4, "drop"), (50.4, 52.5, "break"), (52.5, 60.9, "run"), (60.9, DUR, "logo")):
    seg = mix[int(a * SR):int(b_ * SR)]
    print(f"  {name:5s} rms {20 * np.log10(np.sqrt(np.mean(seg ** 2)) + 1e-9):.1f} dBFS")
