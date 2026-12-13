// Arrangements: several plant files in one picture (arrange.html). Plants are linked, not
// copied: the arrangement keeps each file's path and reads it fresh, and the lab server
// tells the page when one changes on disk (saving it in the plant lab, say), so the
// picture follows. Here you only place them: across, lift and depth on a stage, size and
// turn. The camera (Flat, or Perspective that raises and shrinks with distance, plus an
// orbit angle) is saved with the arrangement. Drawing happens in the lab's engine worker
// (plant-lab-worker.js, scene()), with each plant drawn and sorted by the original code.

import { setupFullscreen } from './lab-fullscreen.js';

const $ = (id) => document.getElementById(id);
const STORE = 'plantArrange.v1';
const SIZES = [['640x480', '640 × 480'], ['960x720', '960 × 720'], ['1280x960', '1280 × 960'], ['1920x1080', '1920 × 1080'], ['1080x1080', '1080 × 1080']];
const CAMERA = { mode: 'flat', angle: 0, zoom: 2, pan: { x: 0, y: 0 }, distance: 800, rise: 150 };
const SCENE = { size: '1280x960', bg: '#000000', draw: 'solids', smooth: false };
const SPIN_DEGREES_PER_SECOND = 20;

function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value == null || value === false) continue;
    if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (key === 'class') el.className = value;
    else if (key === 'html') el.innerHTML = value;
    else if (['value', 'checked', 'disabled', 'hidden', 'selected'].includes(key)) el[key] = value;
    else el.setAttribute(key, value === true ? '' : value);
  }
  el.append(...kids.flat().filter((kid) => kid != null && kid !== false));
  return el;
}
const fmt = new Intl.NumberFormat('en', { maximumFractionDigits: 1 });
const uid = () => Math.random().toString(36).slice(2, 10);
const stable = (value) => JSON.stringify(value, (_, x) => (x && typeof x === 'object' && !Array.isArray(x)
  ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x));

// ------------------------------------------------------------------ state

// A: the arrangement as it is in this browser (kept in localStorage, so a reload loses
// nothing), with the file it came from and what that file held when last saved or opened.
function fresh() {
  return { file: null, name: 'Untitled', plants: [], camera: structuredClone(CAMERA), scene: { ...SCENE }, selected: null, saved: null };
}
function load() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORE));
    if (saved && Array.isArray(saved.plants)) {
      return { ...fresh(), ...saved, camera: { ...structuredClone(CAMERA), ...saved.camera }, scene: { ...SCENE, ...saved.scene } };
    }
  } catch { /* start fresh */ }
  return fresh();
}
let A = load();
const files = new Map(); // plant file path -> { name, data, version, missing, error }
let version = 0, root = null;
let fullscreen = null; // lab-fullscreen.js, set up with the view buttons

function save() {
  localStorage.setItem(STORE, JSON.stringify(A));
  markUnsaved();
}
// What a file holds; also what "unsaved" compares.
function content() {
  return {
    camera: A.camera, scene: A.scene,
    plants: A.plants.map(({ path, name, across, lift, depth, size, turn }) => ({ path, name, across, lift, depth, size, turn })),
  };
}
const unsaved = () => (A.file || A.plants.length ? stable(content()) !== A.saved : false);
const selectedPlant = () => A.plants.find((p) => p.id === A.selected) ?? null;
const tilde = (path) => (root && path?.startsWith(`${root}/`) ? path.slice(root.length + 1) : path);
const settingsOf = (data) => Object.assign({}, data?.view, data?.parts, data?.time, data?.output);

function markUnsaved() {
  const dirty = unsaved();
  $('state').textContent = dirty ? '● unsaved' : '';
  $('title').textContent = `Arrangement · ${A.name}${dirty ? ' (unsaved)' : ''}`;
  document.title = `${A.name}${dirty ? ' •' : ''} · Plant arrangement`;
}
function changed({ panel = false } = {}) {
  save();
  requestRender();
  if (panel) renderPanel();
  else updateFields();
}

async function post(url, body) {
  const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!response.ok) throw new Error(await response.text());
  return response.json();
}
// A message stays up for a few seconds before the usual summary comes back.
let held = 0;
const setStatus = (text, { hold = false } = {}) => {
  if (!hold && performance.now() < held) return;
  $('status').textContent = text;
};
const flash = (text) => { $('status').textContent = text; held = performance.now() + 4000; };
let note = { text: '', bad: false };
function say(text, bad = false) {
  note = { text, bad };
  const out = $('note');
  if (out) { out.textContent = text; out.className = bad ? 'removed' : 'muted'; }
  if (text) flash(text);
}

// ------------------------------------------------------------------ the engine

// The lab's worker, with its own small client: one job at a time, newest wins.
let worker = null, nextId = 1, ready = false;
const waiting = new Map();
let sent = new Map(); // plant file path -> version the worker has

function startWorker() {
  worker?.terminate();
  for (const entry of waiting.values()) entry.reject(new Error('The engine restarted'));
  waiting.clear();
  sent = new Map();
  ready = false;
  worker = new Worker(`plant-lab-worker.js?v=${Date.now()}`, { type: 'module' });
  worker.onmessage = ({ data }) => {
    const entry = waiting.get(data.id);
    if (!entry) return;
    waiting.delete(data.id);
    if (data.type === 'error') entry.reject(Object.assign(new Error(data.message), { info: data }));
    else entry.resolve(data);
  };
  worker.onerror = (event) => {
    event.preventDefault();
    for (const entry of waiting.values()) entry.reject(new Error(event.message || 'The engine worker failed to load'));
    waiting.clear();
  };
  setStatus('Loading the engine…');
  return call('init').then(() => { ready = true; requestRender(); }, (error) => {
    setStatus(`The engine didn't start: ${error.message}`);
    showProblems([`The engine didn't start: ${error.message}`]);
  });
}
function call(type, job) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    worker.postMessage({ type, id, job });
  });
}

function buildJob() {
  const [width, height] = A.scene.size.split('x').map(Number);
  return {
    width, height, bg: A.scene.bg, draw: A.scene.draw, smooth: A.scene.smooth, shapes: 'all', camera: A.camera,
    plants: A.plants.map((p) => {
      const file = files.get(p.path);
      if (!file?.data) return { key: null };
      const s = settingsOf(file.data);
      return {
        key: p.path, version: file.version, name: file.name, data: sent.get(p.path) === file.version ? undefined : file.data,
        age: s.age ?? null, overgrowth: s.overgrowth, rotation: s.rotation, hidden: s.hiddenParts ?? [], gradient: s.gradient ?? 0, lineWidth: s.lineWidth ?? 1,
        across: p.across, lift: p.lift, depth: p.depth, size: p.size, turn: p.turn,
      };
    }),
  };
}

let busy = false, want = false, last = null;
function requestRender() {
  want = true;
  pump();
}
async function pump() {
  if (busy || !want || !ready) return;
  busy = true;
  want = false;
  const job = buildJob();
  try {
    const out = await call('scene', job);
    for (const entry of job.plants) if (entry.key) sent.set(entry.key, entry.version);
    for (const problem of out.problems) sent.delete(job.plants[problem.index]?.key); // send it whole next time
    showFrame(out);
    const lost = A.plants.filter((p) => files.get(p.path)?.missing).length;
    showProblems([
      ...out.problems.map((problem) => `${A.plants[problem.index]?.name ?? 'A plant'}: ${problem.message}`),
      ...(lost ? [`${lost} plant file${lost === 1 ? ' is' : 's are'} missing: see the list (Locate… finds it again).`] : []),
    ]);
    if (out.problems.some((problem) => /No data/.test(problem.message))) want = true;
  } catch (error) {
    if (!/restarted/.test(error.message)) {
      setStatus(`Couldn't draw: ${error.message}`);
      showProblems([`Couldn't draw the arrangement: ${error.message}`]);
    }
  } finally {
    busy = false;
    if (want) pump();
  }
}

function showFrame(out) {
  const canvas = $('canvas');
  if (canvas.width !== out.width || canvas.height !== out.height) {
    canvas.width = out.width;
    canvas.height = out.height;
    fullscreen?.size();
  }
  const pixels = new Uint8ClampedArray(out.pixels);
  last = { ...out, pixels, owners: new Uint16Array(out.owners) };
  const context = canvas.getContext('2d');
  context.putImageData(new ImageData(pixels, out.width, out.height), 0, 0);
  // The selection, on the screen only (PNG takes the pixels without it).
  const index = A.plants.findIndex((p) => p.id === A.selected);
  const info = out.plants.find((p) => p.index === index);
  if (info?.bounds) {
    const { left, top, right, bottom } = info.bounds;
    context.save();
    context.strokeStyle = '#8fd8b0';
    context.setLineDash([4, 3]);
    context.lineWidth = 1;
    context.strokeRect(Math.floor(left) - 3.5, Math.floor(top) - 3.5, Math.ceil(right - left) + 8, Math.ceil(bottom - top) + 8);
    context.restore();
  }
  const shown = out.plants.length;
  $('timing').textContent = `draw ${fmt.format(out.drawMs)} ms`;
  if (!dragging && !spinning) setStatus(`${shown} plant${shown === 1 ? '' : 's'} · ${A.scene.draw}${A.camera.mode === 'perspective' ? ' · perspective' : ''}${A.camera.angle ? ` · orbit ${fmt.format(A.camera.angle)}°` : ''}`);
}

function showProblems(list) {
  $('problems').replaceChildren(...list.map((text) => h('div', { class: 'problem' }, h('p', {}, text))));
}

// ------------------------------------------------------------------ plant files

async function readPlant(path) {
  try {
    const file = await post('/lab/plant/read', { path });
    files.set(path, { name: file.name, data: file.data, version: ++version, missing: false });
  } catch (error) {
    files.set(path, { name: path.split('/').pop().replace(/\.json$/i, ''), data: null, version: ++version, missing: true, error: error.message });
  }
}
async function readPlants(paths = [...new Set(A.plants.map((p) => p.path))]) {
  await Promise.all(paths.map(readPlant));
  post('/lab/watch', { paths: [...files.keys()] }).catch(() => {});
  requestRender();
  renderPanel();
}

// Placed to the right of everything, on the ground, at the front.
function nextAcross() {
  if (!A.plants.length) return 0;
  let right = -Infinity;
  for (const info of last?.plants ?? []) {
    if (!info.bounds) continue;
    const k = info.scale / (A.camera.zoom * (A.plants[info.index]?.size ?? 1));
    const x = (info.bounds.right - ($('canvas').width / 2 + A.camera.pan.x)) / (A.camera.zoom * k);
    right = Math.max(right, x);
  }
  return Number.isFinite(right) ? Math.round(right + 40) : Math.max(...A.plants.map((p) => p.across)) + 150;
}

async function addPlants() {
  try {
    const out = await post('/lab/arrange/add', { near: selectedPlant()?.path ?? A.plants.at(-1)?.path });
    if (out.cancelled) return;
    for (const file of out.plants) {
      files.set(file.path, { name: file.name, data: file.data, version: ++version, missing: false });
      const plant = { id: uid(), path: file.path, name: file.name, across: nextAcross(), lift: 0, depth: 0, size: 1, turn: 0 };
      A.plants.push(plant);
      A.selected = plant.id;
      // the next one goes to the right of this one, before it's drawn: a rough width
      if (last) last.plants.push({ index: A.plants.length - 1, scale: A.camera.zoom, bounds: null });
    }
    if (out.problems.length) say(out.problems.join(' '), true);
    else say(`Added ${out.plants.map((p) => p.name).join(', ')}.`);
    post('/lab/watch', { paths: [...files.keys()] }).catch(() => {});
    save();
    renderPanel();
    await renderNow();
    fit();
  } catch (error) {
    say(`Couldn't add plants: ${error.message}`, true);
  }
}

// A missing file found again: every plant that used the old path uses the new one.
async function locate(plant) {
  try {
    const out = await post('/lab/arrange/add', { near: A.file ?? plant.path });
    if (out.cancelled || !out.plants.length) return;
    const file = out.plants[0], old = plant.path;
    for (const each of A.plants) if (each.path === old) { each.path = file.path; each.name = file.name; }
    files.set(file.path, { name: file.name, data: file.data, version: ++version, missing: false });
    post('/lab/watch', { paths: [...files.keys()] }).catch(() => {});
    say(`${file.name} found: ${tilde(file.path)}.`);
    changed({ panel: true });
  } catch (error) {
    say(`Couldn't locate it: ${error.message}`, true);
  }
}

function removePlant(plant) {
  A.plants = A.plants.filter((p) => p !== plant);
  if (A.selected === plant.id) A.selected = null;
  changed({ panel: true });
}

function select(id) {
  if (A.selected === id) return;
  A.selected = id;
  save();
  renderPanel();
  if (last) showFrame({ ...last, pixels: last.pixels.buffer, owners: last.owners.buffer });
}

// ------------------------------------------------------------------ arrangement files

function useArrangement({ path, name, data }) {
  A = {
    file: path, name, selected: null,
    camera: { ...structuredClone(CAMERA), ...data.camera, pan: { ...CAMERA.pan, ...data.camera?.pan } },
    scene: { ...SCENE, ...data.scene },
    plants: (data.plants ?? []).map((p) => ({
      id: uid(), path: p.path, name: p.name ?? p.path?.split('/').pop().replace(/\.json$/i, ''),
      across: p.across ?? 0, lift: p.lift ?? 0, depth: p.depth ?? 0, size: p.size ?? 1, turn: p.turn ?? 0,
    })),
  };
  A.saved = stable(content());
  save();
  files.clear();
  syncToolbar();
  renderPanel();
  return readPlants();
}

async function openArrangement() {
  if (unsaved() && !confirm(`Open another arrangement? "${A.name}" has unsaved changes, which will be lost.`)) return;
  try {
    const out = await post('/lab/arrange/open', {});
    if (out.cancelled) return;
    await useArrangement(out);
    say(`Opened ${tilde(out.path)}.`);
  } catch (error) {
    say(`Couldn't open it: ${error.message}`, true);
  }
}

function newArrangement() {
  if (unsaved() && !confirm(`Start a new arrangement? "${A.name}" has unsaved changes, which will be lost.`)) return;
  A = fresh();
  save();
  files.clear();
  syncToolbar();
  renderPanel();
  requestRender();
  say('New arrangement.');
}

// A picture of the arrangement for the file's Finder icon: the last frame, at most 512 px.
async function thumbnail() {
  if (!last) return null;
  const source = h('canvas', { width: last.width, height: last.height });
  source.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(last.pixels), last.width, last.height), 0, 0);
  const k = Math.min(1, 512 / Math.max(last.width, last.height));
  const out = h('canvas', { width: Math.round(last.width * k), height: Math.round(last.height * k) });
  out.getContext('2d').drawImage(source, 0, 0, out.width, out.height);
  const blob = await new Promise((done) => out.toBlob(done, 'image/png'));
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

async function saveTo(path) {
  try {
    const out = await post('/lab/arrange/save', { path, data: content(), thumbnail: await thumbnail().catch(() => null) });
    A.file = out.path;
    A.name = out.name;
    A.saved = stable(content());
    save();
    say(`${out.created ? 'Saved' : 'Updated'} ${tilde(out.path)}.`);
    renderPanel();
  } catch (error) {
    say(`Couldn't save: ${error.message}`, true);
  }
}
async function saveAs() {
  try {
    const where = await post('/lab/arrange/save-as', { name: A.file ? `${A.name} 2` : A.name === 'Untitled' ? 'arrangement' : A.name, near: A.file });
    if (!where.cancelled) await saveTo(where.path);
  } catch (error) {
    say(`Couldn't save: ${error.message}`, true);
  }
}
const saveArrangement = () => (A.file ? saveTo(A.file) : saveAs());

// ------------------------------------------------------------------ the picture

function canvasPoint(event) {
  const canvas = $('canvas'), box = canvas.getBoundingClientRect();
  return { x: ((event.clientX - box.left) / box.width) * canvas.width, y: ((event.clientY - box.top) / box.height) * canvas.height };
}
const plantAt = ({ x, y }) => {
  if (!last) return -1;
  const px = Math.floor(x), py = Math.floor(y);
  if (px < 0 || py < 0 || px >= last.width || py >= last.height) return -1;
  return last.owners[py * last.width + px] - 1;
};
// How much a plant is shrunk by perspective where it stands (1 in Flat).
const depthScale = (index) => {
  const info = last?.plants.find((p) => p.index === index);
  return info ? info.scale / (A.camera.zoom * (A.plants[index]?.size ?? 1)) : 1;
};

let dragging = null;
$('canvas').addEventListener('pointerdown', (event) => {
  if (event.button !== 0) return;
  const at = canvasPoint(event), index = plantAt(at);
  if (index >= 0 && A.plants[index]) select(A.plants[index].id);
  dragging = { kind: index >= 0 ? 'plant' : 'view', index, from: at, moved: false };
  event.currentTarget.setPointerCapture(event.pointerId);
  event.currentTarget.classList.add(index >= 0 ? 'dragging' : 'panning');
});
$('canvas').addEventListener('pointermove', (event) => {
  if (!dragging) {
    $('canvas').style.cursor = plantAt(canvasPoint(event)) >= 0 ? 'move' : '';
    return;
  }
  const at = canvasPoint(event), dx = at.x - dragging.from.x, dy = at.y - dragging.from.y;
  dragging.from = at;
  if (!dx && !dy) return;
  dragging.moved = true;
  if (dragging.kind === 'view') {
    A.camera.pan.x += dx;
    A.camera.pan.y += dy;
  } else {
    movePlant(A.plants[dragging.index], dragging.index, dx, dy, event.shiftKey);
  }
  save();
  requestRender();
  updateFields();
});
const endDrag = (event) => {
  if (!dragging) return;
  if (dragging.kind === 'view' && !dragging.moved) select(null); // a click on empty space
  dragging = null;
  event.currentTarget.classList.remove('dragging', 'panning');
  save();
};
$('canvas').addEventListener('pointerup', endDrag);
$('canvas').addEventListener('pointercancel', endDrag);

// Screen movement into stage movement. Flat (or shift in Perspective): across and lift.
// Perspective: up and down the picture is back and forth on the ground. Either way the
// camera's orbit is undone, so a plant follows the pointer from any angle.
function movePlant(plant, index, dx, dy, lifting) {
  if (!plant) return;
  const k = depthScale(index), zoom = A.camera.zoom;
  let ax = dx / (zoom * k), az = 0; // across and toward-you, as the camera sees them
  if (A.camera.mode === 'perspective' && !lifting) {
    // y = horizon + rise * k, k = distance / (distance - z): dy/dz = rise * k² / distance
    az = dy * A.camera.distance / (Math.max(1, A.camera.rise) * k * k);
  } else {
    plant.lift = round1(plant.lift - dy / (zoom * k));
  }
  const angle = (A.camera.angle * Math.PI) / 180, c = Math.cos(angle), s = Math.sin(angle);
  plant.across = round1(plant.across + ax * c - az * s);
  plant.depth = round1(plant.depth - (ax * s + az * c));
}
const round1 = (n) => Math.round(n * 10) / 10;

$('canvas').addEventListener('wheel', (event) => {
  event.preventDefault();
  zoomAt(Math.exp(-event.deltaY * 0.0015), canvasPoint(event));
}, { passive: false });

// Zooms toward a point of the picture, keeping it where it is.
function zoomAt(factor, at) {
  const canvas = $('canvas'), cam = A.camera;
  const zoom = Math.min(200, Math.max(0.05, cam.zoom * factor));
  const f = zoom / cam.zoom;
  at ??= { x: canvas.width / 2, y: canvas.height / 2 };
  const cx = canvas.width / 2 + cam.pan.x, ground = canvas.height * 0.85 + cam.pan.y;
  cam.pan.x = at.x - (at.x - cx) * f - canvas.width / 2;
  cam.pan.y = at.y - (at.y - ground) * f - canvas.height * 0.85;
  cam.zoom = zoom;
  changed();
}

// Every plant in view, 90% of the picture, from the last drawing's bounds.
function fit() {
  if (!last) return;
  const boxes = last.plants.map((p) => p.bounds).filter(Boolean);
  if (!boxes.length) return;
  const left = Math.min(...boxes.map((b) => b.left)), right = Math.max(...boxes.map((b) => b.right));
  const top = Math.min(...boxes.map((b) => b.top)), bottom = Math.max(...boxes.map((b) => b.bottom));
  const canvas = $('canvas'), cam = A.camera;
  const f = Math.min((canvas.width * 0.9) / Math.max(1, right - left), (canvas.height * 0.9) / Math.max(1, bottom - top));
  const cx = canvas.width / 2 + cam.pan.x, ground = canvas.height * 0.85 + cam.pan.y;
  const midX = cx + ((left + right) / 2 - cx) * f, midY = ground + ((top + bottom) / 2 - ground) * f;
  cam.zoom = Math.min(200, Math.max(0.05, cam.zoom * f));
  cam.pan.x += canvas.width / 2 - midX;
  cam.pan.y += canvas.height / 2 - midY;
  changed();
}
// Draws now and waits for it (Fit measures the result).
async function renderNow() {
  requestRender();
  while (busy || want) await new Promise((done) => setTimeout(done, 16));
}

function orbit(degrees) {
  A.camera.angle = wrap(A.camera.angle + degrees);
  changed();
}
const wrap = (d) => ((((d + 180) % 360) + 360) % 360) - 180;

let spinning = false;
async function spin() {
  const button = document.querySelector('[data-view="spin"]');
  if (spinning) {
    spinning = false;
    button.textContent = 'Spin';
    button.setAttribute('aria-pressed', 'false');
    A.camera.angle = Math.round(A.camera.angle);
    changed();
    return;
  }
  spinning = true;
  button.textContent = '❚❚ Spin';
  button.setAttribute('aria-pressed', 'true');
  let before = performance.now();
  while (spinning) {
    await new Promise(requestAnimationFrame);
    const now = performance.now();
    if (busy) continue;
    A.camera.angle = wrap(A.camera.angle + (SPIN_DEGREES_PER_SECOND * Math.min(0.1, (now - before) / 1000)));
    before = now;
    save();
    requestRender();
    updateFields();
  }
}

function savePng() {
  if (!last) return;
  const canvas = h('canvas', { width: last.width, height: last.height });
  canvas.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(last.pixels), last.width, last.height), 0, 0);
  canvas.toBlob((blob) => {
    const link = h('a', { href: URL.createObjectURL(blob), download: `${A.name}.png`.replace(/[^\w.@ -]+/g, '-') });
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    setStatus(`Saved ${link.download}`);
  }, 'image/png');
}

document.querySelector('.view-tools').addEventListener('click', (event) => {
  const action = event.target.closest('button')?.dataset.view;
  if (action === 'left') orbit(-15);
  else if (action === 'right') orbit(15);
  else if (action === 'in') zoomAt(1.25);
  else if (action === 'out') zoomAt(0.8);
  else if (action === 'fit') fit();
  else if (action === 'spin') spin();
  else if (action === 'png') savePng();
});
fullscreen = setupFullscreen($('stage'), $('fullscreen'));

document.addEventListener('keydown', (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
    event.preventDefault();
    saveArrangement();
    return;
  }
  if (event.metaKey || event.ctrlKey || event.altKey || event.target.closest('input, select, textarea')) return;
  if (event.key === 'ArrowLeft') orbit(-15);
  else if (event.key === 'ArrowRight') orbit(15);
  else if (event.key === '+' || event.key === '=') zoomAt(1.25);
  else if (event.key === '-') zoomAt(0.8);
  else if (event.key === '0') fit();
  else if (event.key === 'f') fullscreen.toggle();
  else if (event.key === 's') spin();
  else return;
  event.preventDefault();
});

// ------------------------------------------------------------------ the panel

function syncToolbar() {
  $('draw').value = A.scene.draw;
  $('cameraMode').value = A.camera.mode;
}
$('draw').addEventListener('change', (event) => { A.scene.draw = event.target.value; changed({ panel: true }); });
$('cameraMode').addEventListener('change', (event) => { A.camera.mode = event.target.value; changed({ panel: true }); });
$('addPlants').addEventListener('click', addPlants);

// A number field bound to a getter and setter; updateFields refreshes them while dragging.
const bound = [];
function numberField(label, get, set, { step = 1, unit = '', min, max, title } = {}) {
  const input = h('input', { type: 'number', step, min, max, value: fmt.format(get()).replace(/,/g, '') });
  input.addEventListener('input', () => {
    const value = Number(input.value);
    if (!Number.isFinite(value) || input.value === '') return;
    set(value);
    changed();
  });
  bound.push(() => { if (document.activeElement !== input) input.value = String(round1(get())); });
  return h('label', { class: 'field', title }, h('span', {}, label), input, unit ? h('small', { class: 'muted' }, unit) : null);
}
function updateFields() {
  for (const refresh of bound) refresh();
  markUnsaved();
}

function renderPanel() {
  bound.length = 0;
  const out = [];
  const needs = root ? null : 'Needs the lab server (node tools/plant-lab.mjs)';

  // the file
  out.push(h('fieldset', {}, h('legend', {}, 'Arrangement'),
    h('p', { class: 'muted' }, A.file ? tilde(A.file) : 'Not saved yet.', unsaved() ? ' · has unsaved changes' : A.file ? ' · saved' : ''),
    h('div', { class: 'field-row save-row' },
      h('button', { disabled: !!needs, title: needs, onclick: saveArrangement }, A.file ? `Save "${A.name}"` : 'Save…'), h('span', { class: 'muted' }, '⌘S'),
      h('button', { disabled: !!needs, title: needs, onclick: saveAs }, 'Save as…'),
      h('button', { disabled: !!needs, title: needs, onclick: openArrangement }, 'Open…'),
      h('button', { onclick: newArrangement }, 'New')),
    h('p', { id: 'note', class: note.bad ? 'removed' : 'muted' }, note.text)));

  // the plants
  const list = h('div', { class: 'plant-list' });
  A.plants.forEach((plant, index) => {
    const file = files.get(plant.path);
    const row = h('div', { class: `plant-row${plant.id === A.selected ? ' selected' : ''}${file?.missing ? ' missing' : ''}`, onclick: () => select(plant.id) },
      h('div', { class: 'plant-name' }, h('b', {}, file?.name ?? plant.name), h('small', { class: 'muted' }, tilde(plant.path))),
      file?.missing ? h('span', { class: 'removed' }, 'missing') : null,
      file?.missing ? h('button', { onclick: (event) => { event.stopPropagation(); locate(plant); } }, 'Locate…')
        : h('a', { class: 'open', href: `plant-lab.html#open=${encodeURIComponent(plant.path)}`, target: 'plantlab', title: 'Edit this plant in the plant lab; saving it there updates it here', onclick: (event) => event.stopPropagation() }, 'Open in lab'),
      h('button', { class: 'remove', title: 'Take it out of the arrangement (the file stays)', onclick: (event) => { event.stopPropagation(); removePlant(plant); } }, '✕'));
    row.dataset.index = index;
    list.append(row);
  });
  out.push(h('fieldset', {}, h('legend', {}, `Plants (${A.plants.length})`),
    A.plants.length ? list : h('p', { class: 'muted' }, 'No plants yet. Add plant files saved in the plant lab; they stay linked, so saving one there updates it here.'),
    h('div', { class: 'field-row save-row' }, h('button', { disabled: !!needs, title: needs, onclick: addPlants }, 'Add plants…'))));

  // the selected plant
  const plant = selectedPlant();
  if (plant) {
    const file = files.get(plant.path);
    const s = settingsOf(file?.data);
    out.push(h('fieldset', { class: 'placing' }, h('legend', {}, `Placing · ${file?.name ?? plant.name}`),
      h('div', { class: 'fields' },
        numberField('Across', () => plant.across, (v) => { plant.across = v; }, { unit: 'mm', title: 'Left and right on the stage' }),
        numberField('Lift', () => plant.lift, (v) => { plant.lift = v; }, { unit: 'mm', title: 'Height of its base above the ground' }),
        numberField('Depth', () => plant.depth, (v) => { plant.depth = v; }, { step: 5, unit: 'mm, back +', title: 'How far back it stands: what\'s in front, how plants weave in Solids, and with Perspective, how far off it is' }),
        numberField('Size', () => plant.size, (v) => { plant.size = Math.max(0.01, v); }, { step: 0.05, unit: '×', min: 0.01 }),
        numberField('Turn', () => plant.turn, (v) => { plant.turn = v; }, { step: 15, unit: '°, added to its own' })),
      h('div', { class: 'field-row save-row' },
        h('button', { title: 'Depth: in front of every other plant', onclick: () => { plant.depth = Math.min(0, ...A.plants.filter((p) => p !== plant).map((p) => p.depth)) - 20; changed(); } }, 'To front'),
        h('button', { title: 'Depth: behind every other plant', onclick: () => { plant.depth = Math.max(0, ...A.plants.filter((p) => p !== plant).map((p) => p.depth)) + 20; changed(); } }, 'To back'),
        h('button', { title: 'Back on the ground, unturned, full size', onclick: () => { Object.assign(plant, { lift: 0, size: 1, turn: 0 }); changed(); } }, 'Reset')),
      h('p', { class: 'muted' }, `From its file: day ${s.age ?? 'at maturity'}, turned ${s.rotation?.x ?? 0}°${s.hiddenParts?.length ? `, ${s.hiddenParts.length} part kinds hidden` : ''}. Everything about the plant itself is edited in the lab.`)));
  }

  // the camera
  const cam = A.camera;
  const perspective = cam.mode === 'perspective';
  out.push(h('fieldset', {}, h('legend', {}, 'Camera'),
    h('p', { class: 'muted' }, perspective
      ? 'Perspective: plants further back stand higher and smaller. Drag a plant up or down to move it back or forward; shift-drag lifts it.'
      : 'Flat: straight on, nothing shrinks with distance; depth only decides what\'s in front. Drag a plant anywhere.'),
    h('div', { class: 'fields' },
      numberField('Orbit', () => cam.angle, (v) => { cam.angle = wrap(v); }, { step: 15, unit: '°', title: 'Turns the camera around the middle of the arrangement' }),
      numberField('Zoom', () => cam.zoom, (v) => { cam.zoom = Math.max(0.05, v); }, { step: 0.1, unit: 'px per mm' }),
      perspective ? numberField('Lens', () => cam.distance, (v) => { cam.distance = Math.max(10, v); }, { step: 50, unit: 'mm to the stage', title: 'Shorter: things shrink faster with distance' }) : null,
      perspective ? numberField('Horizon', () => cam.rise, (v) => { cam.rise = v; }, { step: 10, unit: 'px above the ground', title: 'How far up the picture the furthest plants rise' }) : null),
    h('div', { class: 'field-row save-row' },
      h('button', { onclick: fit }, 'Fit'),
      h('button', { onclick: () => { A.camera = { ...structuredClone(CAMERA), mode: cam.mode, zoom: cam.zoom, pan: { ...cam.pan } }; changed({ panel: true }); } }, 'Straight on'))));

  // the picture
  out.push(h('fieldset', {}, h('legend', {}, 'Picture'),
    h('div', { class: 'fields' },
      h('label', { class: 'field' }, h('span', {}, 'Size'), h('select', { onchange: (event) => { A.scene.size = event.target.value; changed(); } },
        ...SIZES.map(([value, label]) => h('option', { value, selected: value === A.scene.size }, label)))),
      h('label', { class: 'field' }, h('span', {}, 'Background'), h('input', { type: 'color', value: A.scene.bg, oninput: (event) => { A.scene.bg = event.target.value; changed(); } })),
      h('span', { class: 'field check' }, h('input', { type: 'checkbox', id: 'smooth', checked: A.scene.smooth, onchange: (event) => { A.scene.smooth = event.target.checked; changed(); } }),
        h('label', { for: 'smooth' }, 'Smooth lines')))));

  $('panel').replaceChildren(...out);
  markUnsaved();
}

// ------------------------------------------------------------------ live updates

function connect() {
  const events = new EventSource('/lab/events');
  events.onmessage = async (message) => {
    const event = JSON.parse(message.data);
    if (event.type === 'hello') setLive('ok', 'live');
    else if (event.type === 'page') location.reload();
    else if (event.type === 'change') startWorker(); // engine code or data changed
    else if (event.type === 'plant-file' && files.has(event.path)) {
      await readPlant(event.path);
      requestRender();
      renderPanel();
      flash(`${files.get(event.path)?.name ?? 'A plant'} changed on disk; redrawn.`);
    }
  };
  events.onerror = () => setLive('bad', 'server stopped? reconnecting…');
}
function setLive(kind, text) {
  const live = $('live');
  live.className = `title-bar-status ${kind}`;
  live.textContent = text;
}

// ------------------------------------------------------------------ start

async function boot() {
  syncToolbar();
  renderPanel();
  try {
    const response = await fetch('/lab/status', { cache: 'no-store' });
    if (!response.ok) throw new Error(String(response.status));
    root = (await response.json()).root;
    connect();
  } catch {
    setLive('off', 'no server');
    showProblems(['Arrangements need the lab server: run node tools/plant-lab.mjs and open the address it prints, with /arrange.html.']);
  }
  await startWorker();
  // The open arrangement: read again from its file unless it has unsaved changes here.
  if (A.file && root && !unsaved()) {
    try { await useArrangement(await post('/lab/arrange/read', { path: A.file })); return; } catch (error) { say(`Couldn't reopen ${A.name}: ${error.message}`, true); }
  }
  if (root) await readPlants();
  if (A.plants.length && !last) { await renderNow(); }
}
boot();
