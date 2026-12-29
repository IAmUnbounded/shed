import React, {useEffect, useState} from 'react';
import {AbsoluteFill, Audio, Sequence, continueRender, delayRender, staticFile, useCurrentFrame} from 'remotion';
import {ThreeCanvas} from '@remotion/three';
import * as THREE from 'three';
import {C, F, ShedLogo} from './shed-tour';
import {LaunchScene, Shots} from './teaser/scene';
import {CAPTIONS, T, ramp, smooth} from './teaser/timeline';
import SHOTS from '../public/teaser/shots.json';

// "Meet Shed": a 65-second, music-only launch teaser. A laptop on a dark desk shows a wall of agent terminals,
// one of them stuck on a question nobody has seen; the voxel Shed mascot drops in, its eyes switch on at the
// beat drop, the screen becomes Shed in a browser tab, the phone on the desk lights up and you tap Yes. Then a run
// through every feature, one or two bars each, numbered on screen. Ends on the pixel logo.
// Landscape 1920x1080, 30 fps. Music: public/audio/shed-launch.mp3 (made by video/scripts/launch-music.py + ffmpeg).
export const LAUNCH_FRAMES = T.end;

const FONTS: [string, string][] = [
  ['Bricolage Grotesque', 'fonts/BricolageGrotesque.woff2'],
  ['IBM Plex Sans', 'fonts/IBMPlexSans.woff2'],
  ['IBM Plex Mono', 'fonts/IBMPlexMono.woff2'],
  ['Silkscreen', 'fonts/Silkscreen.woff2'],
];
// Every captured Shed screen (video/capture/teaser.mjs) plus the tab icon.
const IMAGES: Record<string, string> = {favicon: 'product/shed-favicon.svg', ...Object.fromEntries(Object.entries(SHOTS).map(([name, s]) => [name, s.file]))};

// Fonts and the captured screens must be loaded before the first frame paints the screen textures.
const useAssets = () => {
  const [handle] = useState(() => delayRender('launch assets'));
  const [shots, setShots] = useState<Shots | null>(null);
  useEffect(() => {
    const fonts = Promise.all(FONTS.map(([family, file]) => new FontFace(family, `url(${staticFile(file)})`).load().then(face => { document.fonts.add(face); })));
    const imgs = Promise.all(Object.entries(IMAGES).map(([k, file]) => new Promise<[string, HTMLImageElement]>((res, rej) => {
      const im = new Image();
      im.onload = () => res([k, im]);
      im.onerror = () => rej(new Error(`could not load ${file}`));
      im.src = staticFile(file);
    })));
    Promise.all([fonts, imgs]).then(([, list]) => {
      setShots(Object.fromEntries(list) as Shots);
      continueRender(handle);
    });
  }, [handle]);
  return shots;
};

// ---------- the logo card ----------
const Bokeh: React.FC<{f: number}> = ({f}) => (
  <AbsoluteFill>
    {[[260, 220, 90, 0.18], [1610, 170, 70, 0.14], [1720, 880, 120, 0.1], [180, 900, 60, 0.12], [980, 120, 50, 0.08]].map(([x, y, r, a], i) => (
      <div key={i} style={{position: 'absolute', left: x - r + Math.sin(f * 0.02 + i) * 14, top: y - r, width: r * 2, height: r * 2, borderRadius: '50%',
        background: `radial-gradient(circle, rgba(255,170,100,${a}) 0%, rgba(255,170,100,${a * 0.6}) 55%, rgba(255,170,100,0) 72%)`, filter: 'blur(6px)'}} />
    ))}
    <AbsoluteFill style={{background: 'repeating-linear-gradient(90deg, rgba(255,255,255,0.012) 0 40px, rgba(0,0,0,0.02) 40px 92px)'}} />
  </AbsoluteFill>
);

const LogoCard: React.FC = () => {
  const f = useCurrentFrame();
  const rows = Math.floor(smooth(ramp(f, 2, 20)) * 15);
  const letters = 'shed';
  const fadeOut = 1 - smooth(ramp(f, 104, 132));
  const grow = 0.965 + 0.035 * smooth(ramp(f, 0, 130));
  return (
    <AbsoluteFill style={{background: '#050505'}}>
      <Bokeh f={f} />
      <AbsoluteFill style={{alignItems: 'center', justifyContent: 'center', opacity: fadeOut, filter: `blur(${(1 - fadeOut) * 6}px)`}}>
        <div style={{display: 'flex', alignItems: 'center', gap: 36, transform: `scale(${grow})`}}>
          <ShedLogo size={300} frame={f + 20} rowsShown={rows} tile={false} />
          <div style={{fontFamily: F.pixel, fontSize: 210, lineHeight: 1, color: C.cream, letterSpacing: '0.02em', display: 'flex', marginTop: 20}}>
            {letters.split('').map((ch, i) => {
              const at = 16 + i * 4;
              const on = f >= at;
              const flick = f >= at && f < at + 3 && (f - at) % 2 === 0;
              return <span key={i} style={{opacity: on ? (flick ? 0.35 : 1) : 0, color: f >= at && f < at + 2 ? C.mint : C.cream}}>{ch}</span>;
            })}
          </div>
        </div>
      </AbsoluteFill>
      <AbsoluteFill style={{alignItems: 'center', justifyContent: 'center', opacity: fadeOut}}>
        <div style={{marginTop: 470, textAlign: 'center', opacity: smooth(ramp(f, 40, 56)), transform: `translateY(${(1 - smooth(ramp(f, 40, 58))) * 14}px)`}}>
          <div style={{fontFamily: F.display, fontWeight: 500, fontSize: 46, color: '#e9e1d2'}}>Every coding agent across your machines, from anywhere.</div>
          <div style={{fontFamily: F.pixel, fontSize: 24, color: C.mint, letterSpacing: '0.14em', marginTop: 22, opacity: smooth(ramp(f, 52, 64))}}>FREE · OPEN SOURCE · PRIVATE TAILSCALE · MAC · WINDOWS · LINUX</div>
        </div>
      </AbsoluteFill>
      <AbsoluteFill style={{background: 'radial-gradient(ellipse at center, rgba(0,0,0,0) 45%, rgba(0,0,0,0.7) 100%)'}} />
    </AbsoluteFill>
  );
};

// ---------- the feature captions ----------
// Lower left: the feature's number in the pixel font, then one line. Each wipes in after its cut and leaves at the next.
const Captions: React.FC = () => {
  const f = useCurrentFrame();
  const i = CAPTIONS.findIndex(([a, b]) => f >= a && f < b);
  const shade = smooth(ramp(f, CAPTIONS[0][0] - 6, CAPTIONS[0][0] + 4)) * (1 - smooth(ramp(f, T.s9 - 2, T.s9 + 6)));
  if (i < 0) return <AbsoluteFill style={{background: 'linear-gradient(to top, rgba(0,0,0,0.72), rgba(0,0,0,0.35) 22%, rgba(0,0,0,0) 46%)', opacity: shade, pointerEvents: 'none'}} />;
  const [a, b, text] = CAPTIONS[i];
  const short = b - a < 40;
  const wipe = smooth(ramp(f, a, a + (short ? 6 : 9)));
  const out = 1 - smooth(ramp(f, b - 4, b));
  const rise = (1 - smooth(ramp(f, a, a + 10))) * 18;
  return (
    <AbsoluteFill style={{pointerEvents: 'none'}}>
      <AbsoluteFill style={{background: 'linear-gradient(to top, rgba(0,0,0,0.72), rgba(0,0,0,0.35) 22%, rgba(0,0,0,0) 46%)', opacity: shade}} />
      <div style={{position: 'absolute', left: 104, bottom: 92, opacity: out, transform: `translateY(${rise}px)`}}>
        <div style={{fontFamily: F.pixel, fontSize: 26, color: C.mint, letterSpacing: '0.12em', marginBottom: 14, opacity: f >= a && f < a + 3 && (f - a) % 2 === 0 ? 0.3 : 1}}>
          {String(i + 1).padStart(2, '0')} <span style={{color: 'rgba(126,226,192,0.45)'}}>/ {String(CAPTIONS.length).padStart(2, '0')}</span>
        </div>
        <div style={{fontFamily: F.display, fontWeight: 600, fontSize: 64, lineHeight: 1.05, color: '#f6efe2', letterSpacing: '-0.01em', textShadow: '0 2px 24px rgba(0,0,0,0.55)',
          clipPath: `inset(-20px ${(1 - wipe) * 100}% -20px -20px)`}}>
          {text}
        </div>
      </div>
    </AbsoluteFill>
  );
};

const FadeIn: React.FC = () => {
  const f = useCurrentFrame();
  return f < 10 ? <AbsoluteFill style={{background: '#000', opacity: 1 - smooth(f / 10)}} /> : null;
};

export const ShedLaunch: React.FC<{fx?: string}> = ({fx}) => {
  const shots = useAssets();
  return (
    <AbsoluteFill style={{background: '#000'}}>
      <Sequence durationInFrames={T.logo} name="3D">
        {shots && (
          <ThreeCanvas width={1920} height={1080} flat shadows="soft" dpr={1} gl={{antialias: false, powerPreference: 'high-performance', toneMapping: THREE.NoToneMapping}} camera={{fov: 30, near: 0.01, far: 20, position: [0.6, 0.25, 0.6]}}>
            <LaunchScene shots={shots} fx={fx} />
          </ThreeCanvas>
        )}
      </Sequence>
      <Sequence from={T.logo} name="logo">
        <LogoCard />
      </Sequence>
      <Captions />
      <FadeIn />
      <Audio src={staticFile('audio/shed-launch.mp3')} />
    </AbsoluteFill>
  );
};
