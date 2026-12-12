#!/usr/bin/env node
// Renders a plant's life, with overgrowth, straight to a video file. The plant is grown
// and drawn by the same engine and drawing code as the web page, and each day's raw
// pixels are piped into ffmpeg, so nothing is resampled or compressed on the way.
//
// usage: node tools/render-video.mjs <plant> [options]    (--help for the options)

import { readFileSync, readdirSync, mkdirSync, existsSync } from 'node:fs';
import { spawn, execFileSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { parsePlantFile, FADE_FIELDS } from '../src/model/plant.js';
import { PARAMS } from '../src/model/params.js';
import { Tdo } from '../src/model/tdo.js';
import { Turtle, DRAW_MODES } from '../src/model/turtle.js';
import { Raster, RasterSurface } from '../src/model/surface.js';
import { rgb, calcSCurveCoeffs } from '../src/model/support.js';
import { fitPlant, centerAtScale, drawPlantInto } from '../src/ui/thumbnail.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const HELP = `Render a PlantStudio plant growing, with overgrowth, to a video.

usage: plantvideo <plant> [options]
       plantvideo --list

  <plant>              one of your plants (plants/<name>.json, saved in the plant lab), a plant's
                       name from the bundled libraries (e.g. phlox, "garden tomato"), or a path
                       to a .json snapshot or a .pla file (its first plant, or --pick NAME).
                       Your plants come first, and bring their own draw mode, outline width,
                       background, frame rate and (if they have any) overgrowth, unless you
                       give those options here

Growth
  --days N             extra days past maturity (default 150; 0 = the original's life only)
  --rate PCT           daily growth past maturity, in percent (default 3)
  --mode MODE          where extra weight goes: wake (default), swell, none
Drawing
  --draw MODE          solids (default), frames, boxes
  --line-width N       outline thickness in pixels for boxes and frames (default 1); stems
                       keep their own widths
  --size WxH           frame size in pixels (default 1920x1080)
  --mature-scale       draw at the mature plant's scale (overgrowth runs off the edges);
                       the default fits the plant on its last day
  --zoom Z             zoom in (or out, below 1) around the middle of the frame after fitting,
                       e.g. 1.25; parts past the edges are cut off (default 1)
  --bg COLOUR          background colour, e.g. '#ffe8f0' (default white)
  --tile IMAGE         wallpaper image tiled behind the plant with hard pixels
  --tile-width N       shrink the wallpaper image to N pixels across first (default 32; 0 = as is)
  --pixel N            wallpaper pixel size, for an 860-wide picture; scales with --size (default 3)
Video
  --format FORMAT      prores (default): ProRes 4444 .mov, full-resolution colour; plays right in
                               QuickTime, Finder and editing apps (Final Cut, Premiere, Resolve)
                       lossless: H.264 in RGB, bit-exact pixels, small file; only VLC, mpv and IINA
                               read it right (other players show wrong colours, e.g. black as green)
                       share:  H.264 for posting online, pixels doubled first when 1080p or smaller
                       png:    a folder of PNG frames, bit-exact
  --fps N              frames (days) per second (default 24)
  --spins N            once fully grown, turn the plant N times around its stem (default 0), the
                       way the app's rotate tool does; the frame then fits every angle
  --spin-step K        turn K of the original's 256 steps a frame (default 2: 128 frames a turn,
                       5.3s at 24 fps); 1 is slowest and smoothest
  --hold SECONDS       hold the last frame at the end (default 2)
  -o, --out PATH       output file or folder (default: <plant>-overgrowth-<W>x<H>.<ext> here)
`;

function fail(message) {
  console.error(`plantvideo: ${message}`);
  process.exit(1);
}

const { values: opt, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    days: { type: 'string' },
    rate: { type: 'string' },
    mode: { type: 'string' },
    draw: { type: 'string' },
    'line-width': { type: 'string' },
    size: { type: 'string', default: '1920x1080' },
    'mature-scale': { type: 'boolean', default: false },
    zoom: { type: 'string', default: '1' },
    bg: { type: 'string' },
    tile: { type: 'string' },
    'tile-width': { type: 'string', default: '32' },
    pixel: { type: 'string', default: '3' },
    format: { type: 'string', default: 'prores' },
    fps: { type: 'string' },
    hold: { type: 'string', default: '2' },
    spins: { type: 'string', default: '0' },
    'spin-step': { type: 'string', default: '2' },
    out: { type: 'string', short: 'o' },
    pick: { type: 'string' },
    list: { type: 'boolean', default: false },
    help: { type: 'boolean', short: 'h', default: false },
  },
});

const number = (name, { min = -Infinity, max = Infinity, integer = false } = {}) => {
  const value = Number(opt[name]);
  if (!Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) {
    fail(`--${name} must be ${integer ? 'a whole number' : 'a number'} from ${min} to ${max} (got "${opt[name]}")`);
  }
  return value;
};
const oneOf = (name, choices) => {
  if (!choices.includes(opt[name])) fail(`--${name} must be one of ${choices.join(', ')} (got "${opt[name]}")`);
  return opt[name];
};

// ------------------------------------------------------------------ plants

const decode = (path) => parsePlantFile(new TextDecoder('windows-1252').decode(readFileSync(path))).plants;
const libraries = () => readdirSync(join(ROOT, 'data')).filter((name) => name.endsWith('.pla')).sort()
  .map((name) => ({ library: name.replace(/\.pla$/, ''), plants: decode(join(ROOT, 'data', name)) }));

if (opt.help) {
  console.log(HELP);
  process.exit(0);
}
if (opt.list) {
  const mine = existsSync(join(ROOT, 'plants')) ? readdirSync(join(ROOT, 'plants')).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).sort() : [];
  if (mine.length) console.log(`Your plants (plants/):\n  ${mine.join(', ')}`);
  for (const { library, plants } of libraries()) console.log(`${library}:\n  ${plants.map((p) => p.name).join(', ')}`);
  process.exit(0);
}
if (positionals.length !== 1) {
  console.log(HELP);
  process.exit(positionals.length ? 1 : 0);
}

// A snapshot from the plant lab (plants/<name>.json): its original PlantStudio plant with
// every saved value set, 3D objects and fade colours included.
const BY_ID = new Map([...PARAMS.filter((p) => p.type !== 'header'), ...FADE_FIELDS].map((p) => [p.id, p]));
let snapshot = null;
function fromSnapshot(path) {
  let data;
  try { data = JSON.parse(readFileSync(path, 'utf8')); } catch (error) { fail(`couldn't read ${path}: ${error.message}`); }
  const all = libraries().filter(({ library }) => library === data.source?.library).flatMap(({ plants }) => plants);
  const original = all.find((p) => p.name === data.source?.plant) ?? libraries()[0].plants[0];
  const plant = original.copy();
  plant.name = path.split('/').pop().replace(/\.json$/i, '');
  for (const [id, value] of Object.entries(data.plant ?? {})) {
    const param = BY_ID.get(id);
    if (!param) continue;
    if (param.type === 'tdo') {
      const tdo = new Tdo(value.name ?? '');
      tdo.points = (value.points ?? []).map((q) => [...q]);
      tdo.triangles = (value.triangles ?? []).map((q) => [...q]);
      tdo.originPointIndex = value.origin ?? 0;
      plant.set(param, tdo);
    } else plant.set(param, param.scurve ? { ...plant.get(param), ...value } : value);
  }
  const g = plant.pGeneral;
  g.ageAtWhichFloweringStarts = Math.min(g.ageAtWhichFloweringStarts, g.ageAtMaturity);
  for (const curve of [g.growthSCurve, plant.pFruit.sCurveParams, plant.pLeaf.sCurveParams]) calcSCurveCoeffs(curve);
  snapshot = data;
  return plant;
}

function findPlant(query) {
  if (query.toLowerCase().endsWith('.json')) return existsSync(query) ? fromSnapshot(query) : fail(`no file ${query}`);
  const mine = join(ROOT, 'plants', `${query}.json`);
  if (existsSync(mine)) return fromSnapshot(mine);
  if (query.toLowerCase().endsWith('.pla') || existsSync(query)) {
    if (!existsSync(query)) fail(`no file ${query}`);
    const plants = decode(query);
    if (!plants.length) fail(`${query} has no plants in it`);
    if (!opt.pick) return plants[0];
    const found = plants.find((p) => p.name.toLowerCase() === opt.pick.toLowerCase());
    if (!found) fail(`no plant called "${opt.pick}" in ${query}; it has: ${plants.map((p) => p.name).join(', ')}`);
    return found;
  }
  const all = libraries().flatMap(({ plants }) => plants);
  const wanted = query.toLowerCase();
  const exact = all.find((p) => p.name.toLowerCase() === wanted);
  if (exact) return exact;
  const close = all.filter((p) => p.name.toLowerCase().includes(wanted));
  if (close.length === 1) return close[0];
  if (close.length > 1) fail(`"${query}" matches ${close.map((p) => p.name).join(', ')}; say which`);
  fail(`no plant called "${query}"; plantvideo --list shows them all`);
}

// ------------------------------------------------------------------ settings

const base = findPlant(positionals[0]);
// Options you didn't give: from the snapshot if it has them, else the usual defaults.
{
  const s = snapshot ?? {};
  const grown = s.time?.overgrowth?.days > 0 ? s.time.overgrowth : null;
  const fallback = {
    days: grown ? grown.days : 150, rate: grown ? grown.rate : 3, mode: grown ? grown.mode : 'wake',
    draw: s.view?.draw ?? 'solids', 'line-width': s.view?.lineWidth ?? 1, bg: s.view?.bg ?? '#ffffff', fps: s.output?.fps ?? 24,
  };
  for (const [name, value] of Object.entries(fallback)) opt[name] ??= String(value);
}
const days = number('days', { min: 0, max: 2000, integer: true });
const rate = number('rate', { min: 0, max: 100 }) / 100;
const mode = oneOf('mode', ['wake', 'swell', 'none']);
const lineWidth = number('line-width', { min: 1, max: 40, integer: true });
const drawMode = { ...DRAW_MODES[oneOf('draw', ['solids', 'frames', 'boxes'])], ...(lineWidth > 1 ? { outlineWidth: lineWidth } : {}) };
const format = oneOf('format', ['prores', 'lossless', 'share', 'png']);
const fps = number('fps', { min: 1, max: 240 });
const hold = number('hold', { min: 0, max: 60 });
const spins = number('spins', { min: 0, max: 20 });
const zoom = number('zoom', { min: 0.1, max: 20 });
const spinStep = number('spin-step', { min: 1, max: 32, integer: true });
const sizeMatch = /^(\d+)x(\d+)$/.exec(opt.size);
if (!sizeMatch) fail(`--size must look like 1920x1080 (got "${opt.size}")`);
let [width, height] = [Number(sizeMatch[1]), Number(sizeMatch[2])];
if (width < 16 || height < 16 || width * height > 7680 * 4320) fail('--size must be between 16x16 and 7680x4320');
width -= width % 2; // most video encoders need even sizes
height -= height % 2;
const bgMatch = /^#?([0-9a-f]{6})$/i.exec(opt.bg);
if (!bgMatch) fail(`--bg must be a colour like '#ffe8f0' (got "${opt.bg}")`);
const bg = parseInt(bgMatch[1], 16);
const background = { color: rgb(bg >> 16, bg >> 8, bg) };

try {
  execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
} catch {
  fail('ffmpeg is not installed (brew install ffmpeg)');
}

// The wallpaper, made the way the web page makes it: shrunk to the tile width (ffmpeg's
// area averaging, close to the browser's), then each pixel blown up to a square.
if (opt.tile) {
  if (!existsSync(opt.tile)) fail(`no file ${opt.tile}`);
  const probe = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', opt.tile]).toString().trim();
  const [imageWidth, imageHeight] = probe.split(',').map(Number);
  if (!imageWidth || !imageHeight) fail(`couldn't read ${opt.tile} as an image`);
  const tileWidth = number('tile-width', { min: 0, max: 4096, integer: true });
  const across = Math.max(1, Math.round(tileWidth || imageWidth));
  const down = Math.max(1, Math.round((imageHeight * across) / imageWidth));
  const small = execFileSync('ffmpeg', ['-v', 'error', '-i', opt.tile, '-frames:v', '1', '-vf', `scale=${across}:${down}:flags=area`, '-f', 'rawvideo', '-pix_fmt', 'rgba', '-'], { maxBuffer: 1 << 28 });
  const smallPixels = new Uint32Array(small.buffer, small.byteOffset, across * down);
  const requested = Math.max(1, Math.round((number('pixel', { min: 1, max: 64, integer: true }) * width) / 860));
  const size = Math.max(1, Math.min(requested, Math.floor(4096 / Math.max(across, down))));
  const tile = { width: across * size, height: down * size, pixels: new Uint32Array(across * size * down * size) };
  for (let y = 0; y < tile.height; y++) {
    for (let x = 0; x < tile.width; x++) tile.pixels[y * tile.width + x] = smallPixels[Math.floor(y / size) * across + Math.floor(x / size)];
  }
  background.tile = tile;
}

// ------------------------------------------------------------------ grow and encode

const plant = base.copy();
Object.assign(plant.overgrowth, { days, rate, swell: mode === 'swell', wake: mode === 'wake' });
const last = plant.lastDay();

// The frame: the mature plant's, or the one that fits the plant on its last day. With
// spins, the last day's plant is measured at every angle it will be drawn at, and the
// frame fits all of them, so it stays in view and its base stays put as it turns.
// Turns are in the original's units: 256 steps to a full turn, about 1.4 degrees each.
const STEPS = 256;
const spinFrames = Math.round((spins * STEPS) / spinStep);
let frame;
if (opt['mature-scale']) {
  plant.setAge(plant.pGeneral.ageAtMaturity);
  frame = fitPlant(plant, width, height);
} else {
  plant.setAge(last);
  if (!spinFrames) {
    frame = fitPlant(plant, width, height);
  } else {
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
    for (let step = 0; step < STEPS; step += Math.min(spinStep, 4)) {
      plant.xRotation = (step * 360) / STEPS;
      const b = plant.measure(1, 0, 0);
      left = Math.min(left, b.left);
      top = Math.min(top, b.top);
      right = Math.max(right, b.right);
      bottom = Math.max(bottom, b.bottom);
    }
    plant.xRotation = 0;
    const size = { left, top, width: Math.max(1, right - left), height: Math.max(1, bottom - top) };
    const scale = Math.min(width / size.width, height / size.height) * 0.9; // fitPlant's margin
    frame = { scale, ...centerAtScale(size, scale, width, height) };
  }
}
plant.reset();
// Zooming keeps the middle of the frame where it is and draws everything bigger around
// it, so it's drawn at full detail rather than enlarged afterwards.
if (zoom !== 1) {
  frame = { scale: frame.scale * zoom, x: width / 2 - (width / 2 - frame.x) * zoom, y: height / 2 - (height / 2 - frame.y) * zoom };
}

const extension = { lossless: 'mp4', prores: 'mov', share: 'mp4', png: '' }[format];
const stem = `${base.name}-overgrowth-${width}x${height}`.replace(/[^\w.-]+/g, '-');
const out = resolve(opt.out ?? (format === 'png' ? stem : `${stem}.${extension}`));
let target = out;
if (format === 'png') {
  mkdirSync(out, { recursive: true });
  target = join(out, 'frame-%04d.png');
}

const encode = {
  lossless: ['-c:v', 'libx264rgb', '-qp', '0', '-preset', 'medium'],
  prores: ['-c:v', 'prores_ks', '-profile:v', '4444', '-pix_fmt', 'yuv444p10le'],
  share: [...(width <= 1920 ? ['-vf', 'scale=iw*2:ih*2:flags=neighbor'] : []), '-c:v', 'libx264', '-crf', '12', '-pix_fmt', 'yuv420p', '-movflags', '+faststart'],
  png: ['-c:v', 'png', '-start_number', '1'],
}[format];
const ffmpeg = spawn('ffmpeg', ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${width}x${height}`, '-framerate', String(fps), '-i', '-', ...encode, target], { stdio: ['pipe', 'inherit', 'pipe'] });
// Node's child pipes on macOS are sockets, which hand ffmpeg 64 KB at a time; for frames
// over 5 MB it then reports "Truncating packet" while probing the input. The frames come
// out whole (checked against the web page's, pixel for pixel), so that line is dropped.
ffmpeg.stderr.on('data', (chunk) => {
  const text = chunk.toString().split('\n').filter((line) => !/^Truncating packet of size \d+ to \d+$/.test(line.trim())).join('\n');
  if (text.trim()) process.stderr.write(text.endsWith('\n') ? text : `${text}\n`);
});
const finished = new Promise((done) => ffmpeg.on('close', done));
ffmpeg.stdin.on('error', () => {}); // ffmpeg quitting early is reported by its exit code

const raster = new Raster(width, height);
const turtle = new Turtle(new RasterSurface(raster));
const bytes = Buffer.from(raster.pixels.buffer);
const send = async () => {
  if (!ffmpeg.stdin.write(bytes)) await new Promise((done) => ffmpeg.stdin.once('drain', done));
};

const what = mode === 'none' || days === 0 ? 'no overgrowth' : `+${days} days at ${opt.rate}% a day, ${mode === 'wake' ? 'waking dormant buds' : 'swelling old parts'}`;
const turning = spinFrames ? `, then ${spins} turn${spins === 1 ? '' : 's'} (${spinFrames} frames)` : '';
console.error(`${base.name}: ${last} days (${what})${turning}, ${width}x${height}, ${format} -> ${out}`);
const started = Date.now();
while (plant.age < last) {
  plant.nextDay();
  drawPlantInto(raster, turtle, plant, frame, drawMode, background);
  await send();
  process.stderr.write(`\r  day ${plant.age} / ${last}, ${plant.partsCreated.toLocaleString('en')} parts`);
}
for (let i = 1; i <= spinFrames; i++) {
  plant.xRotation = (((i * spinStep) % STEPS) * 360) / STEPS;
  drawPlantInto(raster, turtle, plant, frame, drawMode, background);
  await send();
  process.stderr.write(`\r  turning, frame ${i} / ${spinFrames}            `);
}
for (let i = Math.round(hold * fps); i > 0; i--) await send();
ffmpeg.stdin.end();
const code = await finished;
process.stderr.write('\n');
if (code !== 0) fail(`ffmpeg failed (exit code ${code})`);
console.error(`  done in ${((Date.now() - started) / 1000).toFixed(1)}s: ${out}`);
