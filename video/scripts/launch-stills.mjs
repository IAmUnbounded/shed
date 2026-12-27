// Renders chosen frames of the ShedLaunch composition as PNGs for review (bundles once).
// node scripts/launch-stills.mjs 60 180 300 ...   -> out/launch/f<frame>.png
import {bundle} from '@remotion/bundler';
import {renderStill, selectComposition} from '@remotion/renderer';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const frames = process.argv.slice(2).map(Number);
const serveUrl = await bundle({entryPoint: path.join(root, 'src/index.ts')});
const chromiumOptions = {gl: 'angle'};
const inputProps = process.env.FX !== undefined ? {fx: process.env.FX} : {};
const composition = await selectComposition({serveUrl, id: 'ShedLaunch', chromiumOptions, inputProps});
for (const frame of frames) {
  const output = path.join(root, 'out/launch', `f${frame}${process.env.TAG ?? ''}.png`);
  const t = Date.now();
  await renderStill({serveUrl, composition, frame, output, chromiumOptions, inputProps, scale: Number(process.env.SCALE ?? 0.5), onBrowserLog: l => { if (l.type !== 'debug' && l.type !== 'verbose') console.log('[browser]', l.type, l.text.slice(0, 300)); }});
  console.log('still', frame, `${Date.now() - t}ms`, output);
}
