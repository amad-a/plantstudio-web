#!/usr/bin/env node
// The local server for plant-lab.html: serves the repo with caching off, so an edited
// engine file is always fetched fresh, and tells the page when files under src/ or
// data/ change. It also checks each changed .js file with `node --check`, so a syntax
// error arrives with its file, line and column, and it serves the last commit's
// engine under /lab/head/ for the "compare with last commit" view.
//
// usage: node tools/plant-lab.mjs [--port 8124] [--no-open]

import { createServer } from 'node:http';
import { mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { existsSync, statSync, watch, watchFile } from 'node:fs';
import { execFile, spawn } from 'node:child_process';
import { basename, dirname, extname, isAbsolute, join, normalize, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { values: opt } = parseArgs({
  options: {
    port: { type: 'string', default: '8124' },
    'no-open': { type: 'boolean', default: false },
    help: { type: 'boolean', short: 'h', default: false },
  },
});
if (opt.help) {
  console.log('usage: node tools/plant-lab.mjs [--port 8124] [--no-open]\nServes plant-lab.html with live reload.');
  process.exit(0);
}
const PORT = Number(opt.port);

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.gif': 'image/gif',
  '.bmp': 'image/bmp', '.ico': 'image/x-icon', '.svg': 'image/svg+xml', '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8', '.pla': 'application/octet-stream', '.tdo': 'application/octet-stream',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.woff2': 'font/woff2', '.woff': 'font/woff',
};
const NO_STORE = { 'Cache-Control': 'no-store' };

const run = (command, args, options = {}) => new Promise((done) => {
  execFile(command, args, { cwd: ROOT, timeout: 10000, maxBuffer: 1 << 24, ...options }, (error, stdout, stderr) => {
    done({ ok: !error, stdout: String(stdout), stderr: String(stderr) });
  });
});

// `node --check` prints "/abs/file.js:LINE", the line, a caret, a blank line, then
// "SyntaxError: message".
async function check(file) {
  const result = await run(process.execPath, ['--check', join(ROOT, file)]);
  if (result.ok) return { file, ok: true };
  const text = result.stderr;
  const where = /:(\d+)\s*\n/.exec(text);
  const caret = /\n( *)\^/.exec(text);
  const message = /^(\w*Error: .*)$/m.exec(text);
  return {
    file, ok: false,
    line: where ? Number(where[1]) : null,
    column: caret ? caret[1].length + 1 : null,
    message: message ? message[1] : text.trim().split('\n').pop(),
    raw: text.replace(new RegExp(ROOT.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '/', 'g'), ''),
  };
}

async function checkAll() {
  const { stdout } = await run('git', ['ls-files', '-co', '--exclude-standard', 'src']);
  const files = stdout.split('\n').filter((f) => f.endsWith('.js'));
  return (await Promise.all(files.map(check))).filter((r) => !r.ok);
}

async function gitChanges() {
  const { ok, stdout } = await run('git', ['diff', '--numstat', 'HEAD', '--', 'src', 'data']);
  if (!ok) return null;
  const untracked = (await run('git', ['ls-files', '-o', '--exclude-standard', 'src', 'data'])).stdout.split('\n').filter(Boolean);
  return [
    ...stdout.split('\n').filter(Boolean).map((row) => {
      const [added, removed, file] = row.split('\t');
      return { file, added: Number(added) || 0, removed: Number(removed) || 0 };
    }),
    ...untracked.map((file) => ({ file, added: 0, removed: 0, untracked: true })),
  ];
}

// ------------------------------------------------------------------ live reload

const listeners = new Set();
const send = (event) => {
  const data = `data: ${JSON.stringify(event)}\n\n`;
  for (const response of listeners) response.write(data);
};
const pending = new Map();
function changed(file) {
  clearTimeout(pending.get(file));
  pending.set(file, setTimeout(async () => {
    pending.delete(file);
    const exists = await stat(join(ROOT, file)).then(() => true, () => false);
    const result = file.endsWith('.js') && exists ? await check(file) : { file, ok: true };
    send({ type: 'change', ...result, removed: !exists });
    const mark = result.ok ? 'ok ' : 'ERR';
    console.log(`${mark} ${file}${result.ok ? '' : `:${result.line}  ${result.message}`}`);
  }, 120));
}
await mkdir(join(ROOT, 'plants'), { recursive: true });
for (const folder of ['src', 'data']) {
  watch(join(ROOT, folder), { recursive: true }, (_, name) => {
    if (name && !/(^|\/)\.|~$|\.swp$/.test(name)) changed(`${folder}/${name.split(sep).join('/')}`);
  });
}
// The lab's own files reload the whole page.
watch(ROOT, (_, name) => {
  if (name && /^(plant-lab|arrange)[\w-]*\.(js|css|html)$/.test(name)) send({ type: 'page', file: name });
});

// ------------------------------------------------------------------ plant files

// The libraries in data/, the bundled seven first in their usual order, then any others.
const BUNDLED = ['Wildflowers', 'Garden flowers', 'Garden plants', 'Bushes and shrubs', 'Grassy plants', 'New version 2 plants', 'Strange breeder plants'];
async function libraries() {
  const names = (await readdir(join(ROOT, 'data'))).filter((f) => f.endsWith('.pla') && !f.startsWith('.')).map((f) => f.slice(0, -4));
  return [...BUNDLED.filter((name) => names.includes(name)), ...names.filter((name) => !BUNDLED.includes(name)).sort()];
}

// Your plants: snapshot files (<name>.json), anywhere, but plants/ by default. A snapshot
// is a plant (every parameter's value, and the PlantStudio plant it started from) plus how
// the lab showed it: angle, zoom, size, parts, age, colours, output settings. The page
// builds it; this checks it, adds which engine code it was made with, and writes it.
// Open… and Save as… use macOS's own file dialogs (AppleScript), so the lab knows where
// the file really is, and each saved file gets a picture of the plant as its Finder icon.
const PLANTS = join(ROOT, 'plants');
const THUMBNAILS = join(PLANTS, 'thumbnails');

async function engineVersion() {
  const [head, status] = await Promise.all([run('git', ['rev-parse', '--short', 'HEAD']), run('git', ['status', '--porcelain', '--', 'src'])]);
  return { commit: head.ok ? head.stdout.trim() : null, modified: status.ok && status.stdout.trim() !== '' };
}

const bad = (message, status = 400) => Object.assign(new Error(message), { status });
const plantName = (path) => basename(path).replace(/\.json$/i, '');

// Only absolute .json paths, and only files that are snapshots (or don't exist yet, from Save as).
async function readSnapshot(path) {
  path = String(path ?? '');
  if (/^plants\/[^/]+\.json$/.test(path)) path = join(ROOT, path); // the page's older way of naming them
  if (!isAbsolute(path) || !/\.json$/i.test(path)) throw bad('Not a plant file (.json).');
  const info = await stat(path).catch(() => null);
  if (!info) throw bad(`${path} isn't there any more.`, 404);
  if (info.size > 20 << 20) throw bad(`${path} is too big to be a plant file.`);
  let data;
  try { data = JSON.parse(await readFile(path, 'utf8')); } catch (error) { throw bad(`Couldn't read ${basename(path)}: ${error.message}`); }
  if (data?.format !== 1 || typeof data.plant !== 'object') throw bad(`${basename(path)} isn't a plant lab plant file.`);
  return { path, name: plantName(path), data, engine: await engineVersion() };
}

// A macOS file panel, in front of everything; null if you cancel it. AppKit through JXA,
// as an accessory app: AppleScript's `activate` took about 2 s to bring osascript forward
// before the dialog showed, this takes about 0.1 s.
const PANEL_SCRIPT = `
ObjC.import('AppKit');
function run([kind, folder, name, message, multiple]) {
  const app = $.NSApplication.sharedApplication;
  app.setActivationPolicy($.NSApplicationActivationPolicyAccessory);
  app.activateIgnoringOtherApps(true);
  const panel = kind === 'save' ? $.NSSavePanel.savePanel : $.NSOpenPanel.openPanel;
  panel.message = message;
  panel.directoryURL = $.NSURL.fileURLWithPath(folder);
  panel.allowedFileTypes = $(['json']);
  if (kind === 'save') {
    panel.nameFieldStringValue = name;
    panel.canCreateDirectories = true;
  } else {
    panel.canChooseDirectories = false;
    panel.allowsMultipleSelection = multiple === '1';
  }
  panel.level = $.NSModalPanelWindowLevel;
  if (panel.runModal !== $.NSModalResponseOK) return '';
  if (kind === 'save') return panel.URL.path.js;
  const paths = [];
  const urls = panel.URLs;
  for (let i = 0; i < urls.count; i++) paths.push(urls.objectAtIndex(i).path.js);
  return paths.join('\\n');
}`;
async function panel(kind, { folder, name = '', message = '', multiple = false }) {
  if (folder && existsSync(folder) && !statSync(folder).isDirectory()) folder = dirname(folder);
  const out = await run('osascript', ['-l', 'JavaScript', '-e', PANEL_SCRIPT, kind, folder, name, message, multiple ? '1' : '0'], { timeout: 600000 });
  if (!out.ok) throw bad(`The file dialog failed: ${out.stderr.trim()}`, 500);
  return out.stdout.trim() || null;
}

async function chooseOpen() {
  await mkdir(PLANTS, { recursive: true });
  const path = await panel('open', { folder: PLANTS, message: 'Open a plant' });
  return path ? readSnapshot(path) : { cancelled: true };
}

async function chooseSave(name, near) {
  await mkdir(PLANTS, { recursive: true });
  const folder = near && isAbsolute(near) ? dirname(near) : PLANTS;
  const fileName = `${String(name ?? 'plant').replace(/[/:]/g, '-').trim() || 'plant'}.json`;
  let path = await panel('save', { folder, name: fileName, message: 'Save plant as' });
  if (!path) return { cancelled: true };
  if (!/\.json$/i.test(path)) path += '.json';
  return { path, name: plantName(path) };
}

// Two-space JSON, but a list of numbers (a colour, a point, a triangle) stays on one line.
const pretty = (data) => JSON.stringify(data, null, 2).replace(/\[\s*(-?[\d.e+-]+(?:,\s*-?[\d.e+-]+)*)\s*\]/g, (_, list) => `[${list.split(/,\s*/).join(', ')}]`);

async function saveSnapshot({ path, data, thumbnail }) {
  path = String(path ?? '');
  if (!isAbsolute(path) || !/\.json$/i.test(path)) throw bad('Plant files are .json files.');
  if (!data || typeof data !== 'object' || data.format !== 1 || typeof data.plant !== 'object') throw bad('That snapshot doesn\'t look right.');
  const exists = await stat(path).then(() => true, () => false);
  if (exists) await readSnapshot(path); // only ever replaces a plant file
  const { name: _, file: __, path: ___, ...rest } = data;
  const out = { format: 1, saved: new Date().toISOString(), engine: await engineVersion(), ...rest };
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, pretty(out) + '\n', 'utf8');
  console.log(`${exists ? 'saved' : 'created'} ${relative(ROOT, path).startsWith('..') ? path : relative(ROOT, path)}`);
  if (thumbnail) await setIcon(path, Buffer.from(String(thumbnail), 'base64'));
  return { path, name: plantName(path), created: !exists, engine: out.engine };
}

// The plant's picture as the file's Finder icon. macOS keeps a custom icon beside the file's
// contents (in its resource fork), which git and some copies drop, so plants in plants/ also
// keep the picture in plants/thumbnails/<name>.png and get their icon back from it.
const ICON_SCRIPT = 'function run(argv) { ObjC.import("AppKit"); const image = $.NSImage.alloc.initWithContentsOfFile(argv[0]); '
  + 'if (!image || image.isNil()) return "no image"; return $.NSWorkspace.sharedWorkspace.setIconForFileOptions(image, argv[1], 0) ? "ok" : "failed"; }';
const inPlants = (path) => dirname(path) === PLANTS;
async function setIcon(path, png) {
  if (process.platform !== 'darwin' || png.subarray(1, 4).toString() !== 'PNG') return;
  let file = join(THUMBNAILS, `${plantName(path)}.png`);
  if (inPlants(path)) {
    await mkdir(THUMBNAILS, { recursive: true });
    await writeFile(file, png);
  } else {
    file = join(tmpdir(), `plant-icon-${process.pid}-${Date.now()}.png`);
    await writeFile(file, png);
  }
  const out = await run('osascript', ['-l', 'JavaScript', '-e', ICON_SCRIPT, file, path]);
  if (!inPlants(path)) await rm(file, { force: true });
  if (out.stdout.trim() !== 'ok') console.log(`couldn't set the icon of ${path}: ${out.stdout.trim() || out.stderr.trim()}`);
}
const hasIcon = async (path) => (await run('xattr', ['-p', 'com.apple.ResourceFork', path])).ok;

// ------------------------------------------------------------------ arrangements

// An arrangement (arrange.html) places plant files in one picture: where each one stands,
// its size and turn, plus the camera and the picture's settings. It refers to its plant
// files, never copies them, so saving a plant in the lab changes every arrangement it's
// in. Each plant is stored by its path relative to the arrangement (so a folder can move
// as a whole) and by its absolute path (so the arrangement can move on its own).
const ARRANGEMENTS = join(ROOT, 'arrangements');
const ARRANGEMENT = 'plant-arrangement';

async function readArrangement(path) {
  path = String(path ?? '');
  if (!isAbsolute(path) || !/\.json$/i.test(path)) throw bad('Not an arrangement file (.json).');
  if (!(await stat(path).catch(() => null))) throw bad(`${path} isn't there any more.`, 404);
  let data;
  try { data = JSON.parse(await readFile(path, 'utf8')); } catch (error) { throw bad(`Couldn't read ${basename(path)}: ${error.message}`); }
  if (data?.format !== ARRANGEMENT) {
    throw bad(data?.format === 1 && data.plant ? `${basename(path)} is a plant file: use Add plants…` : `${basename(path)} isn't an arrangement.`);
  }
  const folder = dirname(path);
  data.plants = (data.plants ?? []).map((entry) => {
    const near = entry.file ? resolve(folder, entry.file) : null;
    const found = [near, entry.path].find((each) => each && existsSync(each));
    return { ...entry, path: found ?? entry.path ?? near, missing: !found };
  });
  return { path, name: plantName(path), data };
}

async function chooseArrangement() {
  await mkdir(ARRANGEMENTS, { recursive: true });
  const path = await panel('open', { folder: ARRANGEMENTS, message: 'Open an arrangement' });
  return path ? readArrangement(path) : { cancelled: true };
}

// Plant files to add, several at once; files that aren't plant files are reported, not added.
async function choosePlants(near) {
  await mkdir(PLANTS, { recursive: true });
  const out = await panel('open', { folder: near && isAbsolute(near) && existsSync(near) ? near : PLANTS, message: 'Add plants', multiple: true });
  if (!out) return { cancelled: true };
  const plants = [], problems = [];
  for (const path of out.split('\n').filter(Boolean)) {
    try { plants.push(await readSnapshot(path)); } catch (error) { problems.push(error.message); }
  }
  return { plants, problems };
}

async function chooseArrangementSave(name, near) {
  await mkdir(ARRANGEMENTS, { recursive: true });
  const folder = near && isAbsolute(near) ? dirname(near) : ARRANGEMENTS;
  const fileName = `${String(name ?? 'arrangement').replace(/[/:]/g, '-').trim() || 'arrangement'}.json`;
  let path = await panel('save', { folder, name: fileName, message: 'Save arrangement as' });
  if (!path) return { cancelled: true };
  if (!/\.json$/i.test(path)) path += '.json';
  return { path, name: plantName(path) };
}

async function saveArrangement({ path, data, thumbnail }) {
  path = String(path ?? '');
  if (!isAbsolute(path) || !/\.json$/i.test(path)) throw bad('Arrangements are .json files.');
  if (!data || typeof data !== 'object' || !Array.isArray(data.plants)) throw bad('That arrangement doesn\'t look right.');
  const exists = await stat(path).then(() => true, () => false);
  if (exists) await readArrangement(path); // only ever replaces an arrangement
  const folder = dirname(path);
  const plants = data.plants.map(({ missing: _, ...entry }) => ({
    ...entry, file: entry.path ? relative(folder, entry.path).split(sep).join('/') : entry.file,
  }));
  const out = { format: ARRANGEMENT, version: 1, saved: new Date().toISOString(), camera: data.camera, scene: data.scene, plants };
  await mkdir(folder, { recursive: true });
  await writeFile(path, pretty(out) + '\n', 'utf8');
  console.log(`${exists ? 'saved' : 'created'} ${relative(ROOT, path).startsWith('..') ? path : relative(ROOT, path)}`);
  if (thumbnail) await setIcon(path, Buffer.from(String(thumbnail), 'base64'));
  return { path, name: plantName(path), created: !exists };
}

// Plant files an arrangement shows: a change on disk (saving in the lab, or any editor) is
// sent to the pages as { type: 'plant-file', path }. Polled, so replaced files are noticed too.
const watched = new Set();
function watchPlantFiles(paths) {
  for (const path of paths ?? []) {
    if (typeof path !== 'string' || !isAbsolute(path) || !/\.json$/i.test(path) || watched.has(path) || watched.size > 2000) continue;
    watched.add(path);
    watchFile(path, { interval: 600 }, (now, before) => {
      if (now.mtimeMs !== before.mtimeMs || now.size !== before.size) send({ type: 'plant-file', path });
    });
  }
  return { watching: watched.size };
}

// Plants in plants/ that lost their icon (a checkout, a clone, a copy) get it back from the thumbnail.
async function restoreIcons() {
  if (process.platform !== 'darwin') return;
  const files = (await readdir(PLANTS).catch(() => [])).filter((f) => f.endsWith('.json'));
  for (const file of files) {
    const path = join(PLANTS, file), png = join(THUMBNAILS, `${plantName(file)}.png`);
    if (!(await stat(png).then(() => true, () => false)) || (await hasIcon(path))) continue;
    await setIcon(path, await readFile(png));
    console.log(`restored the icon of plants/${file}`);
  }
}

// ------------------------------------------------------------------ videos

// The page records what it shows: it sends each frame's RGBA pixels here, and they go
// straight into ffmpeg with the same settings as tools/render-video.mjs. Videos land in
// videos/ (gitignored).
const VIDEOS = join(ROOT, 'videos');
const ENCODE = {
  prores: { ext: 'mov', args: ['-c:v', 'prores_ks', '-profile:v', '4444', '-pix_fmt', 'yuv444p10le'] },
  lossless: { ext: 'mp4', args: ['-c:v', 'libx264rgb', '-qp', '0', '-preset', 'medium'] },
  share: { ext: 'mp4', args: ['-c:v', 'libx264', '-crf', '12', '-pix_fmt', 'yuv420p', '-movflags', '+faststart'] },
  png: { ext: '', args: ['-c:v', 'png', '-start_number', '1'] },
};
const recordings = new Map();
let nextRecording = 1;

async function startVideo({ name, width, height, fps, format, scale, hold }) {
  const bad = (message) => Object.assign(new Error(message), { status: 400 });
  width = Number(width); height = Number(height); fps = Number(fps); scale = Math.max(1, Math.round(Number(scale) || 1));
  if (!(width > 0 && height > 0 && width * height <= 4096 * 4096)) throw bad('Bad picture size');
  if (!(fps > 0 && fps <= 120)) throw bad('Bad frame rate');
  const encode = ENCODE[format];
  if (!encode) throw bad('Bad format');
  await new Promise((done, fail) => execFile('ffmpeg', ['-version'], (error) => (error ? fail(bad('ffmpeg is not installed (brew install ffmpeg)')) : done())));
  const stem = `${String(name || 'plant').replace(/[^\w.-]+/g, '-').slice(0, 80)}-${new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-')}`;
  await mkdir(VIDEOS, { recursive: true });
  let out = join(VIDEOS, encode.ext ? `${stem}.${encode.ext}` : stem), target = out;
  if (format === 'png') { await mkdir(out, { recursive: true }); target = join(out, 'frame-%04d.png'); }
  // Whole-pixel scaling only, like PNG export; "share" doubles small pictures as the tool does.
  const k = format === 'share' && width * scale <= 1920 ? Math.max(scale, 2) : scale;
  const filter = k > 1 ? ['-vf', `scale=iw*${k}:ih*${k}:flags=neighbor`] : [];
  const ffmpeg = spawn('ffmpeg', ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${width}x${height}`, '-framerate', String(fps), '-i', '-', ...filter, ...encode.args, target], { stdio: ['pipe', 'ignore', 'pipe'] });
  let errors = '';
  ffmpeg.stderr.on('data', (chunk) => {
    errors += chunk.toString().split('\n').filter((line) => line.trim() && !/^Truncating packet of size \d+ to \d+$/.test(line.trim())).join('\n');
  });
  ffmpeg.stdin.on('error', () => {});
  const id = String(nextRecording++);
  recordings.set(id, { ffmpeg, out, width, height, fps, hold: Math.max(0, Number(hold) || 0), frames: 0, last: null,
    closed: new Promise((done) => ffmpeg.on('close', (code) => done(code))), errors: () => errors });
  console.log(`recording ${relative(ROOT, out)}`);
  return { id, file: relative(ROOT, out) };
}

async function writeFrame(id, bytes) {
  const r = recordings.get(id);
  if (!r) throw Object.assign(new Error('No such recording'), { status: 400 });
  if (bytes.length !== r.width * r.height * 4) throw Object.assign(new Error(`Frame is ${bytes.length} bytes, expected ${r.width * r.height * 4}`), { status: 400 });
  r.last = bytes;
  r.frames++;
  if (!r.ffmpeg.stdin.write(bytes)) await new Promise((done) => r.ffmpeg.stdin.once('drain', done));
  return { frames: r.frames };
}

async function finishVideo(id, cancel) {
  const r = recordings.get(id);
  if (!r) throw Object.assign(new Error('No such recording'), { status: 400 });
  recordings.delete(id);
  if (!cancel && r.last) {
    for (let i = Math.round(r.hold * r.fps); i > 0; i--) {
      if (!r.ffmpeg.stdin.write(r.last)) await new Promise((done) => r.ffmpeg.stdin.once('drain', done));
    }
  }
  r.ffmpeg.stdin.end();
  const code = await r.closed;
  if (cancel || !r.frames) {
    const { rm } = await import('node:fs/promises');
    await rm(r.out, { recursive: true, force: true });
    return { cancelled: true };
  }
  if (code !== 0) throw Object.assign(new Error(`ffmpeg failed (exit code ${code}): ${r.errors().slice(-400)}`), { status: 500 });
  console.log(`saved ${relative(ROOT, r.out)} (${r.frames} frames)`);
  return { file: relative(ROOT, r.out), path: r.out, frames: r.frames, seconds: (r.frames + Math.round(r.hold * r.fps)) / r.fps };
}

const readBody = (request, limit = 80 << 20) => new Promise((done, fail) => {
  const chunks = [];
  let size = 0;
  request.on('data', (chunk) => { size += chunk.length; if (size > limit) request.destroy(); else chunks.push(chunk); });
  request.on('end', () => done(Buffer.concat(chunks)));
  request.on('error', fail);
});

const readJson = (request) => new Promise((done, fail) => {
  let body = '';
  request.setEncoding('utf8');
  request.on('data', (chunk) => { body += chunk; if (body.length > 16 << 20) request.destroy(); });
  request.on('end', () => { try { done(JSON.parse(body)); } catch (error) { fail(error); } });
  request.on('error', fail);
});

// ------------------------------------------------------------------ server

async function serveHead(path, response) {
  const file = normalize(path).replace(/^\/+/, '');
  if (file.startsWith('..') || !/^(src|data)\//.test(file)) return notFound(response);
  const { ok, stdout } = await run('git', ['show', `HEAD:${file}`], { encoding: 'latin1' });
  if (!ok) return notFound(response, `${file} isn't in the last commit`);
  response.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream', ...NO_STORE });
  response.end(Buffer.from(stdout, 'latin1'));
}

function notFound(response, message = 'Not found') {
  response.writeHead(404, { 'Content-Type': 'text/plain', ...NO_STORE });
  response.end(message);
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url, 'http://localhost');
  const path = decodeURIComponent(url.pathname);
  try {
    if (path === '/lab/events') {
      response.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'keep-alive', ...NO_STORE });
      response.write(`data: ${JSON.stringify({ type: 'hello' })}\n\n`);
      listeners.add(response);
      const ping = setInterval(() => response.write(': ping\n\n'), 15000);
      request.on('close', () => { clearInterval(ping); listeners.delete(response); });
      return;
    }
    if (path === '/lab/status') {
      const [errors, changes] = await Promise.all([checkAll(), gitChanges()]);
      response.writeHead(200, { 'Content-Type': 'application/json', ...NO_STORE });
      response.end(JSON.stringify({ root: ROOT, errors, changes }));
      return;
    }
    if (path.startsWith('/lab/head/')) return await serveHead(path.slice('/lab/head/'.length), response);
    if (path === '/lab/libraries') {
      response.writeHead(200, { 'Content-Type': 'application/json', ...NO_STORE });
      response.end(JSON.stringify(await libraries()));
      return;
    }
    if (path.startsWith('/lab/video/') && request.method === 'POST') {
      const origin = request.headers.origin;
      if (origin && origin !== `http://127.0.0.1:${PORT}` && origin !== `http://localhost:${PORT}`) return notFound(response);
      const id = url.searchParams.get('id');
      let result;
      try {
        if (path === '/lab/video/start') result = await startVideo(await readJson(request));
        else if (path === '/lab/video/frame') result = await writeFrame(id, await readBody(request));
        else if (path === '/lab/video/finish') result = await finishVideo(id, false);
        else if (path === '/lab/video/cancel') result = await finishVideo(id, true);
        else if (path === '/lab/video/reveal') {
          const file = resolve(ROOT, String((await readJson(request)).file ?? ''));
          if (!file.startsWith(VIDEOS + sep)) return notFound(response);
          if (process.platform === 'darwin') spawn('open', ['-R', file], { stdio: 'ignore', detached: true }).unref();
          result = { ok: true };
        } else return notFound(response);
      } catch (error) {
        response.writeHead(error.status ?? 500, { 'Content-Type': 'text/plain', ...NO_STORE });
        response.end(error.message);
        return;
      }
      response.writeHead(200, { 'Content-Type': 'application/json', ...NO_STORE });
      response.end(JSON.stringify(result));
      return;
    }
    if ((path.startsWith('/lab/arrange/') || path === '/lab/watch') && request.method === 'POST') {
      const origin = request.headers.origin;
      if (origin && origin !== `http://127.0.0.1:${PORT}` && origin !== `http://localhost:${PORT}`) return notFound(response);
      let result;
      try {
        const body = await readJson(request);
        if (path === '/lab/watch') result = watchPlantFiles(body.paths);
        else if (path === '/lab/arrange/open') result = await chooseArrangement();
        else if (path === '/lab/arrange/read') result = await readArrangement(body.path);
        else if (path === '/lab/arrange/add') result = await choosePlants(body.near);
        else if (path === '/lab/arrange/save-as') result = await chooseArrangementSave(body.name, body.near);
        else if (path === '/lab/arrange/save') result = await saveArrangement(body);
        else return notFound(response);
      } catch (error) {
        response.writeHead(error.status ?? 500, { 'Content-Type': 'text/plain', ...NO_STORE });
        response.end(error.message);
        return;
      }
      response.writeHead(200, { 'Content-Type': 'application/json', ...NO_STORE });
      response.end(JSON.stringify(result));
      return;
    }
    if (path.startsWith('/lab/plant/') && request.method === 'POST') {
      // Only from the lab page itself, not from another site the browser has open.
      const origin = request.headers.origin;
      if (origin && origin !== `http://127.0.0.1:${PORT}` && origin !== `http://localhost:${PORT}`) return notFound(response);
      let result;
      try {
        const body = await readJson(request);
        if (path === '/lab/plant/open') result = await chooseOpen();
        else if (path === '/lab/plant/read') result = await readSnapshot(body.path);
        else if (path === '/lab/plant/save-as') result = await chooseSave(body.name, body.near);
        else if (path === '/lab/plant/save') result = await saveSnapshot(body);
        else if (path === '/lab/plant/icon') {
          await readSnapshot(body.path);
          result = { had: await hasIcon(body.path) };
          if (!result.had || body.force) await setIcon(body.path, Buffer.from(String(body.thumbnail ?? ''), 'base64'));
        } else return notFound(response);
      } catch (error) {
        response.writeHead(error.status ?? 500, { 'Content-Type': 'text/plain', ...NO_STORE });
        response.end(error.message);
        return;
      }
      response.writeHead(200, { 'Content-Type': 'application/json', ...NO_STORE });
      response.end(JSON.stringify(result));
      return;
    }

    const file = resolve(ROOT, `.${path.endsWith('/') ? `${path}plant-lab.html` : path}`);
    if (file !== ROOT && !file.startsWith(ROOT + sep)) return notFound(response);
    if (relative(ROOT, file).split(sep).some((part) => part.startsWith('.'))) return notFound(response);
    const body = await readFile(file);
    response.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream', ...NO_STORE });
    response.end(body);
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'EISDIR') return notFound(response);
    response.writeHead(500, { 'Content-Type': 'text/plain' });
    response.end(String(error));
  }
});

server.on('error', (error) => {
  console.error(error.code === 'EADDRINUSE' ? `Port ${PORT} is in use; try --port ${PORT + 1}` : error.message);
  process.exit(1);
});
server.listen(PORT, '127.0.0.1', () => {
  const address = `http://127.0.0.1:${PORT}/plant-lab.html`;
  console.log(`Plant lab: ${address}\nWatching src/ and data/. Ctrl-C stops it.`);
  if (!opt['no-open'] && process.platform === 'darwin') spawn('open', [address], { stdio: 'ignore', detached: true }).unref();
  restoreIcons().catch((error) => console.log(`icons: ${error.message}`));
});
