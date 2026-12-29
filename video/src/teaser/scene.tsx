// The 3D scene for frames 0..T.logo: lights, camera, live screen textures and the lens (depth of field, bloom, grain).
import React, {useEffect, useLayoutEffect, useMemo, useRef} from 'react';
import * as THREE from 'three';
import {useThree} from '@react-three/fiber';
import {Bloom, DepthOfField, EffectComposer, Noise, ToneMapping, Vignette} from '@react-three/postprocessing';
import {BlendFunction, DepthOfFieldEffect, ToneMappingMode} from 'postprocessing';
import {RectAreaLightUniformsLib} from 'three/examples/jsm/lights/RectAreaLightUniformsLib.js';
import {RoomEnvironment} from 'three/examples/jsm/environments/RoomEnvironment.js';
import {continueRender, delayRender, useCurrentFrame} from 'remotion';
import {Laptop, Mascot, Phone, Room} from './models';
import {PHONE_H, PHONE_W, Shots, paintPhone, paintScreen} from './textures';
import {T, camAt, mascotAt, screenAt, screenLightAt} from './timeline';

RectAreaLightUniformsLib.init();

export type {Shots};

const useCanvasTexture = (w: number, h: number) => useMemo(() => {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 16;
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  return {canvas: c, ctx: c.getContext('2d')!, tex: t};
}, [w, h]);

const DOF_TARGET: [number, number, number] = [0, 0, 0];

// The effect composer builds its passes a render or two after it mounts, so the first frames a browser tab draws
// would come out black. Until it has settled, render each frame again on the next animation frames.
const Settle: React.FC = () => {
  const f = useCurrentFrame();
  const {advance} = useThree();
  const count = useRef(0);
  useEffect(() => {
    if (count.current++ > 3) return;
    const h = delayRender('settle effect composer');
    let raf = 0, n = 0;
    const tick = () => { advance(performance.now()); if (++n < 3) raf = requestAnimationFrame(tick); else continueRender(h); };
    raf = requestAnimationFrame(tick);
    return () => { cancelAnimationFrame(raf); continueRender(h); };
  }, [f, advance]);
  return null;
};

export const LaunchScene: React.FC<{shots: Shots; fx?: string}> = ({shots, fx = 'dof,bloom,tone,vig,noise'}) => {
  const on = (k: string) => fx.split(',').includes(k);
  const f = useCurrentFrame();
  const {camera, gl, scene} = useThree();
  const dof = useRef<DepthOfFieldEffect>(null);
  const curtainTarget = useMemo(() => { const o = new THREE.Object3D(); o.position.set(0.2, 0.9, -1.15); return o; }, []);

  // soft studio reflections for the aluminium, glass and lacquer
  useMemo(() => {
    const pm = new THREE.PMREMGenerator(gl);
    scene.environment = pm.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environmentIntensity = 0.12;
    scene.background = new THREE.Color('#050505');
  }, [gl, scene]);

  const screen = useCanvasTexture(2400, 1500);
  const phone = useCanvasTexture(PHONE_W, PHONE_H);
  const sm = screenAt(f);
  paintScreen(screen.ctx, f, sm, shots);
  screen.tex.needsUpdate = true;
  paintPhone(phone.ctx, f, shots);
  phone.tex.needsUpdate = true;

  const cam = camAt(f);
  useLayoutEffect(() => {
    const c = camera as THREE.PerspectiveCamera;
    c.position.set(...cam.pos);
    c.near = 0.01; c.far = 20;
    c.fov = cam.fov;
    c.lookAt(...cam.look);
    c.updateProjectionMatrix();
    c.updateMatrixWorld();
    const e = dof.current;
    if (e) {
      if (!e.target) e.target = new THREE.Vector3();
      e.target.set(...cam.focus);
      e.cocMaterial.focusRange = cam.range;
      e.bokehScale = cam.bokeh;
    }
  });

  const glow = screenLightAt(f);
  const ms = mascotAt(f);
  const shake = f >= T.wake && f < T.wake + 10 ? f : 0;

  return (
    <>
      <Settle />
      <Room />
      <Laptop screen={screen.tex} glow={glow} />
      <Phone screen={phone.tex} shake={shake} />
      <Mascot s={ms} f={f} />

      {/* warm key from the upper left, cool rim from behind on the right, a grazing light on the curtain */}
      <spotLight position={[-0.95, 1.15, 0.75]} angle={0.42} penumbra={0.85} intensity={9} color="#ffd9b0" decay={2} castShadow shadow-mapSize={[2048, 2048]} shadow-bias={-0.0002} shadow-normalBias={0.003} />
      <spotLight position={[0.95, 0.85, -0.95]} angle={0.5} penumbra={0.9} intensity={3.4} color="#a9bbff" decay={2} />
      <primitive object={curtainTarget} />
      <spotLight position={[-1.6, 1.4, 0.2]} angle={0.55} penumbra={1} intensity={6} color="#d7b18f" decay={2} target={curtainTarget} />
      <hemisphereLight args={['#3a3540', '#140806', 0.18]} />

      {fx !== '' && <EffectComposer multisampling={4} renderPriority={1}>
        {on('dof') ? <DepthOfField ref={dof} target={DOF_TARGET} focusRange={0.1} bokehScale={4} resolutionScale={0.75} /> : <></>}
        {on('bloom') ? <Bloom mipmapBlur intensity={0.6} luminanceThreshold={0.95} luminanceSmoothing={0.1} /> : <></>}
        {on('tone') ? <ToneMapping mode={ToneMappingMode.NEUTRAL} /> : <></>}
        {on('vig') ? <Vignette offset={f >= T.factories && f < T.switchDev ? 0.36 : 0.22} darkness={f >= T.factories && f < T.switchDev ? 0.28 : 0.72} /> : <></>}
        {on('noise') ? <Noise premultiply blendFunction={BlendFunction.SCREEN} opacity={0.08} /> : <></>}
      </EffectComposer>}
    </>
  );
};
