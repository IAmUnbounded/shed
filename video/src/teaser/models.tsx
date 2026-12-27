// The 3D set: a dark room with a curtain, a lacquered wood desk, a laptop, a phone and the voxel Shed mascot
// (the pixel shed from Shed's logo, built out of cubes, with glowing eyes in the doorway and a blinking beacon).
import React, {useLayoutEffect, useMemo, useRef} from 'react';
import * as THREE from 'three';
import {RoundedBoxGeometry} from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import {KB, keyLayout, paintLegends, paintWood} from './textures';
import {HINGE, LAP, Mascot as MascotState, PH, V3} from './timeline';

// ---------- room ----------
export const Room: React.FC = () => {
  const wood = useMemo(() => {
    const t = new THREE.CanvasTexture(paintWood(1024));
    t.colorSpace = THREE.SRGBColorSpace;
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(3, 3);
    t.anisotropy = 8;
    return t;
  }, []);
  const curtain = useMemo(() => {
    const g = new THREE.PlaneGeometry(7, 3, 700, 1);
    const p = g.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i);
      p.setZ(i, 0.06 * Math.sin(x * 13 + 0.9 * Math.sin(x * 3.1)) + 0.025 * Math.sin(x * 31 + 1.7));
    }
    g.computeVertexNormals();
    return g;
  }, []);
  return (
    <>
      <mesh rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
        <planeGeometry args={[2.4, 2.4]} />
        <meshPhysicalMaterial map={wood} roughness={0.5} clearcoat={0.6} clearcoatRoughness={0.2} color="#e0b8a6" />
      </mesh>
      <mesh geometry={curtain} position={[0, 1.2, -1.15]}>
        <meshStandardMaterial color="#202022" roughness={0.92} />
      </mesh>
    </>
  );
};

// ---------- laptop ----------
const ALU = {color: '#2b2c30', metalness: 0.82, roughness: 0.42};
export const Laptop: React.FC<{screen: THREE.Texture; glow: {k: number; intensity: number}}> = ({screen, glow}) => {
  const keys = useMemo(() => keyLayout(), []);
  const keyRef = useRef<THREE.InstancedMesh>(null);
  const legends = useMemo(() => {
    const t = new THREE.CanvasTexture(paintLegends());
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 8;
    return t;
  }, []);
  const baseGeo = useMemo(() => new RoundedBoxGeometry(LAP.W, LAP.baseH, LAP.D, 4, 0.0055), []);
  const lidGeo = useMemo(() => new RoundedBoxGeometry(LAP.W, LAP.lidH, LAP.lidT, 4, 0.0026), []);
  const kx0 = -KB.w / 2, kz0 = KB.z0, keyTop = LAP.baseH + 0.0009;
  useLayoutEffect(() => {
    const m = new THREE.Matrix4();
    keys.forEach((k, i) => {
      m.compose(new THREE.Vector3(kx0 + k.x + k.w / 2, keyTop - 0.0006, kz0 + k.z + k.d / 2), new THREE.Quaternion(), new THREE.Vector3(k.w - 0.0027, 0.0012, k.d - 0.0027));
      keyRef.current!.setMatrixAt(i, m);
    });
    keyRef.current!.instanceMatrix.needsUpdate = true;
  }, [keys, kx0, kz0, keyTop]);
  const glowColor = useMemo(() => new THREE.Color(), []);
  glowColor.set('#7d9fc4').lerp(new THREE.Color('#ffe6c8'), glow.k);
  return (
    <group>
      <mesh geometry={baseGeo} position={[0, LAP.baseH / 2, 0]} castShadow receiveShadow>
        <meshStandardMaterial {...ALU} />
      </mesh>
      {/* keyboard well and keys */}
      <mesh position={[0, LAP.baseH + 0.00005, kz0 + KB.d / 2]} rotation={[-Math.PI / 2, 0, 0]}>
        <planeGeometry args={[KB.w + 0.004, KB.d + 0.004]} />
        <meshStandardMaterial color="#0c0c0d" roughness={0.8} />
      </mesh>
      <instancedMesh ref={keyRef} args={[undefined, undefined, keys.length]} castShadow receiveShadow>
        <boxGeometry />
        <meshStandardMaterial color="#0e0e10" roughness={0.82} />
      </instancedMesh>
      <mesh position={[0, keyTop + 0.0001, kz0 + KB.d / 2]} rotation={[-Math.PI / 2, 0, 0]}>
        <planeGeometry args={[KB.w, KB.d]} />
        <meshBasicMaterial map={legends} transparent color="#9b9b9b" toneMapped={false} depthWrite={false} />
      </mesh>
      {/* trackpad */}
      <mesh position={[0, LAP.baseH + 0.0002, 0.067]} rotation={[-Math.PI / 2, 0, 0]}>
        <planeGeometry args={[0.135, 0.083]} />
        <meshStandardMaterial color="#2e2f33" metalness={0.5} roughness={0.48} />
      </mesh>
      {/* hinge */}
      <mesh position={[0, LAP.baseH, HINGE[2] - 0.001]} rotation={[0, 0, Math.PI / 2]}>
        <cylinderGeometry args={[0.0045, 0.0045, LAP.W * 0.86, 16]} />
        <meshStandardMaterial color="#121214" roughness={0.5} metalness={0.4} />
      </mesh>
      {/* lid */}
      <group position={HINGE} rotation={[-LAP.tilt, 0, 0]}>
        <mesh geometry={lidGeo} position={[0, LAP.lidH / 2, 0]} castShadow receiveShadow>
          <meshStandardMaterial {...ALU} />
        </mesh>
        <mesh position={[0, LAP.lidH / 2, LAP.lidT / 2 + 0.0001]}>
          <planeGeometry args={[LAP.W - 0.006, LAP.lidH - 0.006]} />
          <meshStandardMaterial color="#050506" roughness={0.12} metalness={0.2} />
        </mesh>
        <mesh position={[0, LAP.chin + LAP.dispH / 2, LAP.lidT / 2 + 0.0003]}>
          <planeGeometry args={[LAP.dispW, LAP.dispH]} />
          <meshBasicMaterial map={screen} toneMapped={false} color={new THREE.Color(0.8, 0.8, 0.8)} />
        </mesh>
        <mesh position={[0, LAP.chin + LAP.dispH - 0.0028, LAP.lidT / 2 + 0.0005]}>
          <planeGeometry args={[0.032, 0.0058]} />
          <meshBasicMaterial color="#000" />
        </mesh>
        {/* the screen lights the room: cool over terminals, warm once Shed is up */}
        <rectAreaLight position={[0, LAP.chin + LAP.dispH / 2, LAP.lidT / 2 + 0.002]} rotation={[0, Math.PI, 0]} width={LAP.dispW} height={LAP.dispH} color={glowColor} intensity={glow.intensity} />
      </group>
    </group>
  );
};

// ---------- phone ----------
const roundedRect = (w: number, h: number, r: number) => {
  const s = new THREE.Shape();
  s.moveTo(-w / 2 + r, -h / 2);
  s.lineTo(w / 2 - r, -h / 2); s.quadraticCurveTo(w / 2, -h / 2, w / 2, -h / 2 + r);
  s.lineTo(w / 2, h / 2 - r); s.quadraticCurveTo(w / 2, h / 2, w / 2 - r, h / 2);
  s.lineTo(-w / 2 + r, h / 2); s.quadraticCurveTo(-w / 2, h / 2, -w / 2, h / 2 - r);
  s.lineTo(-w / 2, -h / 2 + r); s.quadraticCurveTo(-w / 2, -h / 2, -w / 2 + r, -h / 2);
  return s;
};
export const Phone: React.FC<{screen: THREE.Texture; shake: number}> = ({screen, shake}) => {
  const body = useMemo(() => {
    const g = new THREE.ExtrudeGeometry(roundedRect(PH.W - 0.0012, PH.L - 0.0012, 0.0098), {depth: PH.H - 0.0012, bevelEnabled: true, bevelSize: 0.0006, bevelThickness: 0.0006, bevelSegments: 3, curveSegments: 16});
    g.translate(0, 0, 0.0006);
    return g;
  }, []);
  const glass = useMemo(() => {
    const g = new THREE.ShapeGeometry(roundedRect(PH.sw, PH.sl, 0.0088), 16);
    const p = g.attributes.position as THREE.BufferAttribute, uv = g.attributes.uv as THREE.BufferAttribute;
    for (let i = 0; i < p.count; i++) uv.setXY(i, p.getX(i) / PH.sw + 0.5, p.getY(i) / PH.sl + 0.5);
    return g;
  }, []);
  const j = shake ? [Math.sin(shake * 91) * 0.0007, 0, Math.cos(shake * 77) * 0.0005] : [0, 0, 0];
  return (
    <group position={[PH.pos[0] + j[0], 0, PH.pos[2] + j[2]]} rotation={[0, PH.yaw, 0]}>
      {/* lying flat, screen up, top of the phone pointing away from the viewer */}
      <group rotation={[-Math.PI / 2, 0, 0]}>
        <mesh geometry={body} castShadow receiveShadow>
          <meshStandardMaterial color="#38393c" metalness={0.85} roughness={0.3} />
        </mesh>
        <mesh position={[0, 0, PH.H + 0.0001]}>
          <shapeGeometry args={[roundedRect(PH.W - 0.0022, PH.L - 0.0022, 0.0092)]} />
          <meshStandardMaterial color="#030303" roughness={0.1} />
        </mesh>
        <mesh geometry={glass} position={[0, 0, PH.H + 0.0003]}>
          <meshBasicMaterial map={screen} toneMapped={false} color={new THREE.Color(0.9, 0.9, 0.9)} />
        </mesh>
      </group>
    </group>
  );
};

// ---------- voxel mascot ----------
export const VOX = 0.0075;
const COL: Record<string, string> = {R: '#d9774f', L: '#a6573d', W: '#f6eedd', P: '#e7dac2', T: '#8a5a3c', D: '#1e1c19', A: '#b9ae9c'};
// The shed from Shed's logo, front view (row 0 is the top). E = eyes, M = beacon, S = signal.
const ROWS = ['..........S.M.S.', '.......RRS..A..S', '......RRRR..A...', '.....RRRRRR.A...', '....RRRRRRRRA...', '...RRRRRRRRRR...', '..RRRRRRRRRRRR..', '.LLLLLLLLLLLLLL.',
  '..WPWPWPWPWPWP..', '..WPTTTTTTTTWP..', '..WPTDDDDDDTWP..', '..WPTDEDDEDTWP..', '..WPTDDDDDDTWP..', '..WPTDDDDDDTWP..', '..WPTDDDDDDTWP..'];
// x: column 7.5 is the centre; y: row 14 sits on the ground; z: the front wall is at zi = 9 (depth 10).
const P = (col: number, row: number, zi: number): V3 => [(col - 7.5) * VOX, (14 - row) * VOX + VOX / 2, (zi - 4.5) * VOX];
const buildShed = () => {
  const body: {p: V3; c: string}[] = [];
  const put = (col: number, row: number, zi: number, c: string) => body.push({p: P(col, row, zi), c: COL[c]});
  // walls: hollow box 12 wide x 7 high x 10 deep, plank stripes
  for (let row = 8; row <= 14; row++) for (let col = 2; col <= 13; col++) for (let zi = 0; zi <= 9; zi++) {
    const edge = col === 2 || col === 13 || zi === 0 || zi === 9;
    if (!edge) continue;
    if (zi === 9) {
      const k = ROWS[row][col];
      if (k === 'D' || k === 'E') { put(col, row, 8, 'D'); continue; } // doorway: recessed one cube
      put(col, row, zi, k);
    } else if (col === 2 || col === 13) put(col, row, zi, zi % 2 ? 'W' : 'P');
    else put(col, row, zi, col % 2 ? 'P' : 'W');
  }
  // roof: a gable running front to back with one cube of overhang; the eave row is darker
  const span: Record<number, [number, number]> = {1: [7, 8], 2: [6, 9], 3: [5, 10], 4: [4, 11], 5: [3, 12], 6: [2, 13], 7: [1, 14]};
  for (let row = 1; row <= 7; row++) {
    const [lo, hi] = span[row];
    for (let col = lo; col <= hi; col++) for (let zi = -1; zi <= 10; zi++) {
      const shell = row === 7 || row === 1 || col === lo || col === hi || zi === -1 || zi === 10 || col === lo + 1 || col === hi - 1;
      if (shell) put(col, row, zi, row === 7 ? 'L' : 'R');
    }
  }
  // antenna
  for (let row = 1; row <= 4; row++) put(12, row, 3, 'A');
  return {
    body,
    eyes: [P(6, 11, 8.35), P(9, 11, 8.35)],
    happy: [P(5, 11, 8.35), P(6, 10, 8.35), P(7, 11, 8.35), P(8, 11, 8.35), P(9, 10, 8.35), P(10, 11, 8.35)],
    mouth: [P(6, 12, 8.35), P(7, 13, 8.35), P(8, 13, 8.35), P(9, 12, 8.35)],
    beacon: P(12, 0, 3),
    signals: [P(10, 0, 3), P(9, 1, 3), P(14, 0, 3), P(15, 1, 3)],
  };
};

export const Mascot: React.FC<{s: MascotState; f: number}> = ({s, f}) => {
  const shed = useMemo(buildShed, []);
  const ref = useRef<THREE.InstancedMesh>(null);
  const geo = useMemo(() => new RoundedBoxGeometry(VOX * 0.965, VOX * 0.965, VOX * 0.965, 2, VOX * 0.1), []);
  const small = useMemo(() => new RoundedBoxGeometry(VOX * 0.9, VOX * 0.9, VOX * 0.9, 2, VOX * 0.12), []);
  useLayoutEffect(() => {
    const m = new THREE.Matrix4(), c = new THREE.Color();
    shed.body.forEach((v, i) => {
      m.makeTranslation(v.p[0], v.p[1], v.p[2]);
      ref.current!.setMatrixAt(i, m);
      ref.current!.setColorAt(i, c.set(v.c));
    });
    ref.current!.instanceMatrix.needsUpdate = true;
    if (ref.current!.instanceColor) ref.current!.instanceColor.needsUpdate = true;
  }, [shed]);
  const mint = '#7ee2c0';
  const eyeK = s.eyes * (1 - s.blink * 0.85);
  const eyes = s.happy ? shed.happy : shed.eyes;
  const sig = (i: number) => {
    const ph = ((f / 15.75 + i * 0.25) % 1);
    return ph < 0.3 ? 1.2 * (1 - ph / 0.3) : 0.12;
  };
  return (
    <group visible={s.visible} position={[s.pos[0], s.pos[1] + s.hop, s.pos[2]]} rotation={[0, s.yaw, 0]} scale={[s.scale * s.sx, s.scale * s.sy, s.scale * s.sx]}>
      <instancedMesh ref={ref} args={[geo, undefined, shed.body.length]} castShadow receiveShadow>
        <meshStandardMaterial roughness={0.6} metalness={0} />
      </instancedMesh>
      {eyes.map((p, i) => (
        <mesh key={`${s.happy}-${i}`} geometry={small} position={p} scale={[1, s.happy ? 1 : Math.max(0.12, 1 - s.blink), 1]}>
          <meshStandardMaterial color={mint} emissive={mint} emissiveIntensity={0.4 + eyeK * 2.6} toneMapped={false} />
        </mesh>
      ))}
      {s.happy && shed.mouth.map((p, i) => (
        <mesh key={`m${i}`} geometry={small} position={p} scale={[1, 0.7, 1]}>
          <meshStandardMaterial color={mint} emissive={mint} emissiveIntensity={0.7} toneMapped={false} />
        </mesh>
      ))}
      <mesh geometry={small} position={shed.beacon}>
        <meshStandardMaterial color={mint} emissive={mint} emissiveIntensity={0.3 + s.beacon * 3.2} toneMapped={false} />
      </mesh>
      {shed.signals.map((p, i) => (
        <mesh key={i} geometry={small} position={p} scale={0.8}>
          <meshStandardMaterial color="#5fae92" emissive="#5fae92" emissiveIntensity={sig(i) * (s.eyes > 0.5 ? 1.6 : 0.5)} toneMapped={false} />
        </mesh>
      ))}
    </group>
  );
};
