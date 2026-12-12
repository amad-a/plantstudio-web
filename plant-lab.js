// The plant lab page. It never imports the engine itself: the engine runs in
// plant-lab-worker.js, restarted on every save, so a broken edit can only break the
// worker, and the page stays up to tell you what went wrong and where.

import { TOPICS, ENUMS } from './plant-lab-guide.js';

const $ = (id) => document.getElementById(id);

function h(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs ?? {})) {
    if (value == null || value === false) continue;
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (key === 'html') node.innerHTML = value;
    else if (key === 'class') node.className = value;
    else if (value === true) node.setAttribute(key, '');
    else node.setAttribute(key, value);
  }
  for (const child of children.flat()) if (child != null && child !== false) node.append(child);
  return node;
}

const fmt = new Intl.NumberFormat('en', { maximumFractionDigits: 1 });
const SOURCE_FILES = ['src/model/plant.js', 'src/model/parts.js', 'src/model/turtle.js', 'src/model/surface.js',
  'src/model/tdo.js', 'src/model/support.js', 'src/model/export.js'];

// ------------------------------------------------------------------ settings

const DEFAULTS = {
  library: null, plant: null, age: null,
  draw: 'solids', lineWidth: 1, gradient: 0, bg: '#ffffff', rotation: { x: 0, y: 0, z: 0 }, zoom: 1, pan: { x: 0, y: 0 }, fit: 'age', size: '640x480',
  overgrowth: { days: 0, rate: 3, mode: 'wake' }, fps: 24, paintOrder: 'engine', paintSeconds: 6, spinSpeed: 45, shapes: 'all', highlight: '#ff0000', highlightOn: true, pngScale: 1, saveFile: 'My plants', smooth: false, hiddenParts: [], videoFormat: 'prores', videoHold: 2,
  overrides: {}, tab: 'pipeline', editor: 'vscode', compare: false, timeout: 10,
};
const STORE = 'plantLab.v1';
let S = (() => {
  try {
    const saved = JSON.parse(localStorage.getItem(STORE) ?? '{}');
    // Fade colours used to be kept apart in saved.gradients; they're knob changes now.
    for (const [key, fades] of Object.entries(saved.gradients ?? {})) {
      for (const [id, value] of Object.entries(fades)) ((saved.overrides ??= {})[key] ??= {})[`${id}Gradient`] ??= value;
    }
    delete saved.gradients;
    return { ...structuredClone(DEFAULTS), ...saved, rotation: { ...DEFAULTS.rotation, ...saved.rotation }, pan: { ...DEFAULTS.pan, ...saved.pan }, overgrowth: { ...DEFAULTS.overgrowth, ...saved.overgrowth } };
  } catch {
    return structuredClone(DEFAULTS);
  }
})();
let saveTimer = 0;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try { localStorage.setItem(STORE, JSON.stringify(S)); } catch { /* private window */ }
  }, 200);
}

const plantKey = () => `${S.library}/${S.plant}`;
const overrides = () => (S.overrides[plantKey()] ??= {});
// Gradient colours per face colour knob ({ field id: TColor }), kept apart from the
// overrides because they aren't plant parameters and never go into a .pla file.
// A face colour's fade colour field (plant.js FADE_FIELDS), if it has one.
const fadeFieldOf = (field) => fieldById.get(`${field.id}Gradient`);

// ------------------------------------------------------------------ page state

let root = null; // the repo's absolute path, from the server, for editor links
let codeChanges = null;
let fields = [], fieldById = new Map(), groups = [];
let baseValues = null, baseMaturity = 100;
let lastStats = null, lastCurve = [], lastParts = [];
const problems = new Map();
const sources = new Map(); // file -> Promise<string>
const reloadLog = [];

function setStatus(text) { $('status').textContent = text; }

// ------------------------------------------------------------------ the engine workers

class EngineError extends Error {
  constructor(info) {
    super(info.message);
    this.lab = info;
  }
}

class Engine {
  constructor(base) {
    this.base = base;
    this.worker = null;
    this.nextId = 1;
    this.waiting = new Map();
    this.playId = 0;
  }

  get alive() { return !!this.worker; }

  start() {
    this.stop();
    const query = new URLSearchParams({ v: Date.now() });
    if (this.base) query.set('base', this.base);
    this.worker = new Worker(`plant-lab-worker.js?${query}`, { type: 'module' });
    this.worker.onmessage = (event) => this.receive(event.data);
    this.worker.onerror = (event) => {
      event.preventDefault();
      this.failAll({
        type: 'error', phase: 'worker', name: 'Error',
        message: event.message || 'The engine worker failed to load. Check the browser console; the lab\'s own plant-lab-worker.js may have a syntax error.',
        stack: event.filename ? `${event.filename}:${event.lineno}:${event.colno}` : '',
      });
    };
    return this.call('init', null, { timeout: Math.max(20000, S.timeout * 1000) });
  }

  stop() {
    this.worker?.terminate();
    this.worker = null;
    this.failAll({ type: 'error', phase: 'stopped', message: 'stopped', quiet: true });
  }

  call(type, job, { onFrame, timeout } = {}) {
    if (!this.worker) return Promise.reject(new EngineError({ type: 'error', phase: 'stopped', message: 'The engine isn\'t running', quiet: true }));
    this.endPlay();
    const id = this.nextId++;
    if (type === 'play' || type === 'paint') this.playId = id;
    return new Promise((resolve, reject) => {
      const entry = { resolve, reject, onFrame, timer: 0 };
      entry.arm = () => {
        clearTimeout(entry.timer);
        entry.timer = setTimeout(() => this.timedOut(id), timeout ?? S.timeout * 1000);
      };
      entry.arm();
      this.waiting.set(id, entry);
      this.worker.postMessage({ type, id, job });
    });
  }

  // A newer job stops a running animation in the worker; this settles its promise.
  endPlay() {
    const entry = this.waiting.get(this.playId);
    if (!entry) return;
    clearTimeout(entry.timer);
    this.waiting.delete(this.playId);
    this.worker?.postMessage({ type: 'stop' });
    entry.resolve({ type: 'stopped' });
  }

  receive(message) {
    const entry = this.waiting.get(message.id);
    if (!entry) return;
    if (message.type === 'frame' && message.playing) {
      entry.arm();
      entry.onFrame?.(message);
      return;
    }
    clearTimeout(entry.timer);
    this.waiting.delete(message.id);
    if (message.type === 'error') entry.reject(new EngineError(message));
    else entry.resolve(message);
  }

  timedOut(id) {
    const entry = this.waiting.get(id);
    if (!entry) return;
    this.waiting.delete(id);
    this.worker?.terminate();
    this.worker = null;
    entry.reject(new EngineError({ type: 'error', phase: 'timeout', message: `No answer after ${S.timeout} s` }));
    this.failAll({ type: 'error', phase: 'stopped', message: 'stopped', quiet: true });
  }

  failAll(info) {
    for (const [id, entry] of this.waiting) {
      clearTimeout(entry.timer);
      entry.reject(new EngineError(info));
      this.waiting.delete(id);
    }
  }
}

const main = new Engine('');
const head = new Engine('/lab/head/');

const syntaxBlocked = () => [...problems.keys()].some((key) => key.startsWith('syntax:'));

async function startEngines() {
  if (syntaxBlocked()) {
    setStatus('Waiting for the syntax error to be fixed…');
    return;
  }
  setStatus('Loading the engine…');
  let ready;
  try {
    ready = await main.start();
  } catch (error) {
    engineFailed(error, 'main');
    return;
  }
  problems.delete('runtime');
  problems.delete('timeout');
  onReady(ready);
  if (S.compare) startCompare();
  await loadPlantInfo();
}

async function startCompare() {
  if (!root) {
    problems.set('compare', { type: 'error', phase: 'compare', message: 'Comparing needs the lab server (node tools/plant-lab.mjs), which serves the last commit\'s code.' });
    renderProblems();
    return;
  }
  try {
    await head.start();
    problems.delete('compare');
    requestCompare();
  } catch (error) {
    engineFailed(error, 'compare');
  }
}

function restartEngines(reason) {
  setStatus(reason);
  main.stop();
  head.stop();
  startEngines();
}

// ------------------------------------------------------------------ plants & parameters

function onReady(ready) {
  groups = ready.groups;
  const firstTime = !fields.length;
  fields = ready.fields;
  fieldById = new Map(fields.map((field) => [field.id, field]));
  const select = $('plant');
  select.replaceChildren(...groups.map((group) => h('optgroup', { label: group.library },
    ...group.plants.map((name) => h('option', { value: JSON.stringify([group.library, name]) }, name)))));
  const known = groups.some((group) => group.library === S.library && group.plants.includes(S.plant));
  if (!known) {
    S.library = groups[0].library;
    S.plant = groups[0].plants[0];
    S.age = null;
  }
  select.value = JSON.stringify([S.library, S.plant]);
  if (firstTime) renderPanel();
}

async function loadPlantInfo() {
  try {
    const info = await main.call('info', { library: S.library, plant: S.plant });
    baseValues = info.values;
    baseMaturity = info.maturity;
  } catch (error) {
    engineFailed(error, 'main');
    return;
  }
  if (S.age == null) S.age = maturity();
  syncAge();
  renderPanel();
  requestRender();
}

function maturity() {
  return overrides().kGeneralAgeAtMaturity ?? baseMaturity;
}
const lastDay = () => maturity() + S.overgrowth.days;

function setOverride(field, value) {
  const base = baseValues?.[field.id];
  const same = field.scurve ? ['x1', 'y1', 'x2', 'y2'].every((k) => Number(value[k]) === Number(base?.[k])) : value === base;
  if (same) delete overrides()[field.id];
  else overrides()[field.id] = value;
  if (field.id === 'kGeneralAgeAtMaturity') syncAge();
  save();
  requestRender();
  updateChangedMarks();
}

function updateChangedMarks() {
  for (const row of document.querySelectorAll('.knob[data-id]')) {
    const changed = row.dataset.id in overrides();
    row.classList.toggle('changed', changed);
    const reset = row.querySelector('button.reset');
    if (reset) reset.hidden = !changed;
  }
  const tab = document.querySelector('#tabs [data-tab="changes"]');
  const count = Object.keys(overrides()).length;
  if (tab) tab.textContent = count ? `Changes (${count})` : 'Changes';
}

// ------------------------------------------------------------------ rendering

function buildJob() {
  const [width, height] = S.size.split('x').map(Number);
  return {
    library: S.library, plant: S.plant, overrides: { ...overrides() },
    age: Math.min(S.age ?? maturity(), lastDay()),
    overgrowth: { ...S.overgrowth }, draw: S.draw, lineWidth: S.lineWidth, gradient: S.gradient,
    rotation: { ...S.rotation }, width, height, fit: S.fit, zoom: S.zoom, pan: { ...S.pan }, bg: S.bg, shapes: S.shapes, smooth: S.smooth, hidden: [...S.hiddenParts],
  };
}
const jobKey = (job) => JSON.stringify(job);

let wantMain = false, mainBusy = false, wantCompare = false, compareBusy = false, playing = false;
let lastMainFrame = null, lastCompareFrame = null;

function requestRender() {
  wantMain = true;
  pumpMain();
  requestCompare();
}

function requestCompare() {
  if (!S.compare) return;
  wantCompare = true;
  pumpCompare();
}

async function pumpMain() {
  if (mainBusy || !wantMain || !main.alive || !baseValues) return;
  mainBusy = true;
  wantMain = false;
  const job = buildJob();
  try {
    const message = await main.call('render', job);
    if (message.type === 'frame') {
      showFrame($('canvas'), message);
      lastMainFrame = { key: jobKey(job), pixels: new Uint32Array(message.pixels.slice(0)) };
      afterFrame(message);
      problems.delete('runtime');
      problems.delete('timeout');
      renderProblems();
      showDiff();
    }
  } catch (error) {
    engineFailed(error, 'main');
  } finally {
    mainBusy = false;
    if (wantMain) pumpMain();
  }
}

async function pumpCompare() {
  if (compareBusy || !wantCompare || !head.alive || !baseValues || playing) return;
  compareBusy = true;
  wantCompare = false;
  const job = buildJob();
  try {
    const message = await head.call('render', job);
    if (message.type === 'frame') {
      showFrame($('compareCanvas'), message);
      lastCompareFrame = { key: jobKey(job), pixels: new Uint32Array(message.pixels.slice(0)) };
      problems.delete('compare');
      renderProblems();
      showDiff();
    }
  } catch (error) {
    engineFailed(error, 'compare');
  } finally {
    compareBusy = false;
    if (wantCompare) pumpCompare();
  }
}

function showFrame(canvas, message) {
  if (canvas.width !== message.width) canvas.width = message.width;
  if (canvas.height !== message.height) canvas.height = message.height;
  const data = new Uint8ClampedArray(message.pixels);
  canvas.getContext('2d').putImageData(new ImageData(data, message.width, message.height), 0, 0);
}

function showDiff() {
  const out = $('diffCount');
  if (!S.compare || !lastMainFrame || !lastCompareFrame || lastMainFrame.key !== lastCompareFrame.key) {
    out.textContent = '';
    return;
  }
  const a = lastMainFrame.pixels, b = lastCompareFrame.pixels;
  let differ = 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) differ++;
  out.textContent = differ ? `· ${differ.toLocaleString()} pixels differ` : '· identical';
}

function afterFrame(message) {
  const s = message.stats;
  lastStats = s;
  lastCurve = message.curve;
  lastParts = message.parts;
  const counts = Object.entries(s.counts ?? {}).filter(([, n]) => n).map(([name, n]) => `${n.toLocaleString()} ${name}`).join(', ');
  $('stats').replaceChildren(
    h('b', {}, `Day ${s.day}`), ` of ${s.lastDay} (mature at ${s.maturity}) · `,
    h('b', {}, `${s.partsCreated.toLocaleString()}`), ' parts made · weight ', h('b', {}, `${fmt.format(s.biomass)}%`), ' of mature',
    h('br'), counts ? `Drawn: ${counts} → ` : '',
    `${s.lines.toLocaleString()} lines, ${s.triangles.toLocaleString()} triangles`,
  );
  $('timing').textContent = message.playing ? `draw ${fmt.format(s.drawMs)} ms` : `grow ${fmt.format(s.growMs)} ms · draw ${fmt.format(s.drawMs)} ms`;
  setStatus(playing ? `Growing… day ${s.day}` : `${S.plant} · ${S.draw}`);
  drawChart();

  if (s.day > 0 && s.painted === 0) problems.set('warn-empty', { warn: true, title: 'Nothing was drawn', message: 'The plant grew but no pixels changed. Check the drawing code, the zoom, or whether sizes came out as 0 or NaN.' });
  else problems.delete('warn-empty');
  if (!Number.isFinite(s.biomass)) problems.set('warn-nan', { warn: true, title: 'Weight is NaN', message: 'totalBiomass_pctMPB isn\'t a number. A division by zero or an undefined value in the growth code usually causes this, and it spreads to every part\'s size.' });
  else problems.delete('warn-nan');
  if (s.skipped?.length) problems.set('warn-skipped', { warn: true, title: 'Some parameter changes were ignored', message: `The engine has no parameter called ${s.skipped.join(', ')}. Reset them on the Changes tab.` });
  else problems.delete('warn-skipped');
  if (s.lastDay !== Number($('age').max)) syncAge(s.lastDay);
}

function drawChart() {
  const svg = $('chart');
  const W = 600, H = 64, pad = 3;
  const days = Math.max(1, lastCurve.length - 1);
  const x = (day) => (day / days) * W;
  const line = (values, max) => values.map((v, day) => (v == null ? null : `${x(day).toFixed(1)},${(H - pad - (v / max) * (H - 2 * pad)).toFixed(1)}`)).filter(Boolean).join(' ');
  const maxBiomass = Math.max(1, ...lastCurve);
  const parts = lastParts.filter((v) => v != null);
  const maxParts = Math.max(1, ...parts);
  const ns = 'http://www.w3.org/2000/svg';
  const make = (tag, attrs) => {
    const node = document.createElementNS(ns, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    return node;
  };
  const mature = lastStats?.maturity ?? 0;
  svg.replaceChildren(
    make('line', { class: 'mature', x1: x(mature), x2: x(mature), y1: 0, y2: H }),
    make('polyline', { class: 'biomass', points: line(lastCurve, maxBiomass) }),
    make('polyline', { class: 'parts', points: line(lastParts, maxParts) }),
    make('line', { class: 'now', x1: x(lastStats?.day ?? 0), x2: x(lastStats?.day ?? 0), y1: 0, y2: H }),
  );
}

$('chart').addEventListener('click', (event) => {
  const box = event.currentTarget.getBoundingClientRect();
  const day = Math.round(((event.clientX - box.left) / box.width) * Math.max(1, lastCurve.length - 1));
  setAge(day);
});

// ------------------------------------------------------------------ age & playing

function syncAge(max = lastDay()) {
  const range = $('age'), number = $('ageNumber');
  range.max = number.max = max;
  if (S.age != null && S.age > max) S.age = max;
  range.value = number.value = S.age ?? max;
  $('ageOf').textContent = `/ ${max}`;
}

function setAge(day) {
  S.age = Math.max(0, Math.min(lastDay(), Math.round(day) || 0));
  syncAge();
  save();
  requestRender();
}

$('age').addEventListener('input', (event) => setAge(Number(event.target.value)));
$('ageNumber').addEventListener('change', (event) => setAge(Number(event.target.value)));

async function play() {
  if (playing) {
    main.endPlay();
    if (playing !== 'grow') setTimeout(play); // switch from painting to growing
    return;
  }
  if (!main.alive || !baseValues) return;
  playing = 'grow';
  $('play').textContent = '■ Stop';
  const job = buildJob();
  job.from = job.age >= lastDay() ? 0 : job.age;
  job.fps = S.fps;
  if (spinning) job.spin = S.spinSpeed;
  const recording = await recorder.begin('grow', S.fps);
  try {
    await main.call('play', job, {
      onFrame: (message) => {
        showFrame($('canvas'), message);
        recorder.add(message);
        S.age = message.stats.day;
        if (message.rotationX != null) S.rotation.x = message.rotationX;
        syncAge();
        afterFrame(message);
      },
    });
    problems.delete('runtime');
  } catch (error) {
    engineFailed(error, 'main');
  } finally {
    playing = false;
    if (recording) recorder.end('grow');
    $('play').textContent = '▶ Grow';
    save();
    renderProblems();
    requestCompare();
  }
}
$('play').addEventListener('click', play);

// Paints the current day's picture shape by shape (see paintShapes in the worker).
async function paint() {
  if (playing) {
    main.endPlay();
    if (playing !== 'paint') setTimeout(paint);
    return;
  }
  if (!main.alive || !baseValues) return;
  playing = 'paint';
  $('paint').textContent = '■ Stop';
  const job = buildJob();
  job.order = S.paintOrder;
  job.seconds = S.paintSeconds;
  job.highlight = S.highlightOn ? S.highlight : null;
  const recording = await recorder.begin('paint', 60);
  const readout = $('paintReadout');
  let finished = false;
  try {
    const message = await main.call('paint', job, {
      onFrame: (frame) => {
        recorder.add(frame);
        showFrame($('canvas'), frame);
        const p = frame.paint;
        const order = p.order === 'walk' ? 'walk order' : p.sorted ? 'back to front' : 'walk order (this mode doesn\'t sort)';
        const last = p.last ? ` · last: ${p.last.kind}${p.last.object ? ` of ${p.last.object}` : ''}, z ${fmt.format(p.last.z)}` : '';
        readout.textContent = `${p.done.toLocaleString()} of ${p.total.toLocaleString()} shapes, ${order}${last}`;
        setStatus(`Painting… ${p.total - p.lines} triangles, ${p.lines} lines`);
      },
    });
    finished = message.type === 'done';
    problems.delete('runtime');
  } catch (error) {
    engineFailed(error, 'main');
  } finally {
    playing = false;
    if (recording) recorder.end('paint');
    $('paint').textContent = '▶ Paint';
    if (!finished) readout.textContent = '';
    renderProblems();
    requestRender(); // back to the normal picture and stats
  }
}
$('paint').addEventListener('click', paint);
// ------------------------------------------------------------------ recording video

// With ● Rec on, the next ▶ Grow, Spin or ▶ Paint is recorded: each frame the picture
// shows is sent to the lab server, which pipes it into ffmpeg (tools/plant-lab.mjs, the
// same settings as tools/render-video.mjs). It stops when that animation stops.
const SPIN_VIDEO_FPS = 30;
const recorder = {
  armed: false, id: null, owner: null, file: '', frames: 0, size: null, queue: Promise.resolve(), failed: null,
  async begin(owner, fps) {
    if (!this.armed || this.id) return false;
    if (!root) { this.note('Recording needs the lab server (node tools/plant-lab.mjs).', true); return false; }
    const [width, height] = S.size.split('x').map(Number);
    const name = `${S.plant}-${owner}-${S.draw}`;
    try {
      const out = await post('/lab/video/start', { name, width, height, fps, format: S.videoFormat, scale: S.pngScale, hold: S.videoHold });
      Object.assign(this, { id: out.id, owner, file: out.file, frames: 0, size: `${width}x${height}`, queue: Promise.resolve(), failed: null });
      this.armed = false;
      this.show();
      return true;
    } catch (error) {
      this.note(`Couldn't start recording: ${error.message}`, true);
      return false;
    }
  },
  add(frame) {
    if (!this.id) return;
    if (`${frame.width}x${frame.height}` !== this.size) { this.end(this.owner); return; }
    const id = this.id, bytes = frame.pixels.slice(0); // the picture keeps its own copy
    this.frames++;
    this.queue = this.queue.then(() => this.failed || fetch(`/lab/video/frame?id=${id}`, { method: 'POST', body: bytes })
      .then(async (response) => { if (!response.ok) this.failed = new Error(await response.text()); }));
    this.show();
  },
  async end(owner) {
    if (!this.id || owner !== this.owner) return;
    const id = this.id;
    this.id = null;
    this.note(`Finishing ${this.file}…`);
    await this.queue;
    try {
      if (this.failed) throw this.failed;
      const out = await post(`/lab/video/finish?id=${id}`, {});
      this.note(`Saved ${out.file} (${out.frames} frames, ${fmt.format(out.seconds)} s).`, false, out.file);
    } catch (error) {
      post(`/lab/video/cancel?id=${id}`, {}).catch(() => {});
      this.note(`Recording failed: ${error.message}`, true);
    }
    this.show();
  },
  show() {
    const button = $('rec');
    button.classList.toggle('on', this.armed || !!this.id);
    button.textContent = this.id ? `● ${this.frames} frames` : this.armed ? '● Armed' : '● Rec';
    button.title = this.id ? 'Recording: stops when the animation stops' : this.armed ? 'The next ▶ Grow, Spin or ▶ Paint will be recorded; click to cancel' : 'Record the next ▶ Grow, Spin or ▶ Paint as a video';
  },
  note(text, bad = false, file = null) {
    const out = $('recNote');
    out.replaceChildren(text, file ? ' ' : '', file ? h('button', { class: 'reveal', onclick: () => post('/lab/video/reveal', { file }) }, 'Show in Finder') : '');
    out.className = `rec-note ${bad ? 'removed' : 'muted'}`;
  },
};
async function post(url, body) {
  const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!response.ok) throw new Error(await response.text());
  return response.json();
}
$('rec').addEventListener('click', () => {
  if (recorder.id) { // stop whatever is being recorded
    if (recorder.owner === 'spin') stopSpin(); else main.endPlay();
    return;
  }
  recorder.armed = !recorder.armed;
  recorder.show();
  if (recorder.armed) recorder.note('Armed: press ▶ Grow, Spin or ▶ Paint to record it.');
});
$('videoFormat').value = S.videoFormat;
$('videoFormat').addEventListener('change', (event) => { S.videoFormat = event.target.value; save(); });

// ------------------------------------------------------------------ parts to draw

// The kinds the worker tags shapes with (installPartKinds), named as the .pla names them.
const PART_GROUPS = [
  ['Stems', [['internodes', 'Internodes'], ['rootTop', 'Root top']]],
  ['Leaves', [['leaves', 'Leaves'], ['petioles', 'Petioles (and compound leaf rachis)'], ['stipules', 'Stipules'], ['seedlingLeaves', 'Seedling leaves']]],
  ['Meristems', [['meristems', 'Meristems (buds)']]],
  ['Inflorescences', [['inflorStalks', 'Peduncles and inflorescence internodes'], ['pedicels', 'Pedicels'], ['bracts', 'Bracts']]],
  ['Flowers', [['buds', 'Flower buds'], ['petals1', 'Petals (first row)'], ['petals2', 'Second petal row'], ['petals3', 'Third petal row'],
    ['petals4', 'Fourth petal row'], ['petals5', 'Fifth petal row'], ['sepals', 'Sepals'], ['styles', 'Styles (pistils)'], ['stigmas', 'Stigmas'],
    ['filaments', 'Filaments (stamens)'], ['anthers', 'Anthers']]],
  ['Fruit', [['fruit', 'Fruit (unripe and ripe)']]],
];

function buildPartsPanel() {
  const panel = $('partsPanel');
  const summary = () => {
    const n = S.hiddenParts.length;
    $('partsSummary').textContent = n ? `Parts drawn (${n} hidden)` : 'Parts drawn (all)';
  };
  const changed = () => { save(); summary(); requestRender(); };
  const boxes = [];
  const groups = PART_GROUPS.map(([title, kinds]) => h('fieldset', {}, h('legend', {}, title),
    ...kinds.map(([id, label]) => {
      const box = h('input', { type: 'checkbox', id: `part-${id}`, checked: !S.hiddenParts.includes(id) });
      box.addEventListener('change', () => {
        S.hiddenParts = box.checked ? S.hiddenParts.filter((k) => k !== id) : [...new Set([...S.hiddenParts, id])];
        changed();
      });
      boxes.push([id, box]);
      return h('div', { class: 'field-row' }, box, h('label', { for: `part-${id}` }, label));
    })));
  const setAll = (on) => {
    S.hiddenParts = on ? [] : PART_GROUPS.flatMap(([, kinds]) => kinds.map(([id]) => id));
    for (const [id, box] of boxes) box.checked = !S.hiddenParts.includes(id);
    changed();
  };
  panel.replaceChildren(
    h('div', { class: 'parts-actions' }, h('button', { onclick: () => setAll(true) }, 'All'), h('button', { onclick: () => setAll(false) }, 'None'),
      h('span', { class: 'muted' }, 'Hidden parts still take up their place; the rest of the plant doesn\'t move.')),
    h('div', { class: 'parts-groups' }, ...groups));
  summary();
}
buildPartsPanel();

$('smooth').checked = S.smooth;
$('smooth').addEventListener('change', (event) => { S.smooth = event.target.checked; save(); requestRender(); });
$('shapes').value = S.shapes;
$('shapes').addEventListener('change', (event) => { S.shapes = event.target.value; save(); requestRender(); });
$('highlightOn').checked = S.highlightOn;
$('highlight').value = S.highlight;
$('highlight').disabled = !S.highlightOn;
$('highlightOn').addEventListener('change', (event) => { S.highlightOn = event.target.checked; $('highlight').disabled = !S.highlightOn; save(); });
$('highlight').addEventListener('input', (event) => { S.highlight = event.target.value; save(); });
$('paintOrder').value = S.paintOrder;
$('paintOrder').addEventListener('change', (event) => { S.paintOrder = event.target.value; save(); });

// ------------------------------------------------------------------ turning, zooming, moving

const wrapDegrees = (d) => ((((Math.round(d) + 180) % 360) + 360) % 360) - 180;

// Sliders on the Angles and Drawing tabs show the view too; refresh them once things settle.
let knobsTimer = 0;
function viewChanged() {
  save();
  requestRender();
  clearTimeout(knobsTimer);
  knobsTimer = setTimeout(() => { if (S.tab === 'angles' || S.tab === 'draw') renderPanel(); }, 250);
}

function turn(dx, dy = 0) {
  S.rotation.x = wrapDegrees(S.rotation.x + dx);
  S.rotation.y = wrapDegrees(S.rotation.y + dy);
  viewChanged();
}

// Zooms by `factor` keeping the canvas pixel (px, py) still (default: the middle).
function zoomBy(factor, px, py) {
  const [width, height] = S.size.split('x').map(Number);
  const cx = width / 2, cy = height / 2;
  px ??= cx; py ??= cy;
  const next = Math.min(40, Math.max(0.1, S.zoom * factor));
  const ratio = next / S.zoom;
  S.pan = { x: px - cx - (px - cx - S.pan.x) * ratio, y: py - cy - (py - cy - S.pan.y) * ratio };
  S.zoom = next;
  viewChanged();
}

// Spinning: turns the plant around its stem continuously, one render at a time. While
// ▶ Grow runs, the worker turns it instead (job.spin), so it spins as it grows.
let spinning = false;
const wrapFloat = (d) => ((((d + 180) % 360) + 360) % 360) - 180;

async function spin() {
  if (spinning) { stopSpin(); return; }
  spinning = true;
  const button = document.querySelector('[data-view="spin"]');
  button.textContent = '■ Spin';
  button.setAttribute('aria-pressed', 'true');
  const recording = await recorder.begin('spin', SPIN_VIDEO_FPS);
  let last = performance.now();
  while (spinning) {
    await new Promise(requestAnimationFrame);
    const now = performance.now();
    // Recording turns by a fixed step a frame, so the video spins evenly however long
    // each frame took to draw.
    const seconds = recording ? 1 / SPIN_VIDEO_FPS : Math.min(0.1, (now - last) / 1000);
    last = now;
    if (playing || !main.alive || !baseValues) continue; // ▶ Grow spins it, ▶ Paint holds still
    S.rotation.x = wrapFloat(S.rotation.x + S.spinSpeed * seconds);
    try {
      const message = await main.call('render', buildJob());
      if (!spinning || playing) continue;
      if (message.type === 'frame') {
        recorder.add(message);
        showFrame($('canvas'), message);
        afterFrame(message);
      }
    } catch (error) {
      if (playing) continue; // the render was cut short by ▶ Grow or ▶ Paint
      engineFailed(error, 'main');
      stopSpin();
    }
  }
}

function stopSpin() {
  if (!spinning) return;
  recorder.end('spin');
  spinning = false;
  const button = document.querySelector('[data-view="spin"]');
  button.textContent = 'Spin';
  button.setAttribute('aria-pressed', 'false');
  S.rotation.x = Math.round(S.rotation.x);
  viewChanged();
}

// The canvas's own pixels, not what the screen shows: the page scales the canvas to fit
// its column, so a screenshot is resampled. Scaling up here is by whole pixels only.
function exactPng() {
  const source = $('canvas'), k = Math.max(1, Math.round(S.pngScale) || 1);
  let canvas = source;
  if (k > 1) {
    canvas = document.createElement('canvas');
    canvas.width = source.width * k;
    canvas.height = source.height * k;
    const context = canvas.getContext('2d');
    context.imageSmoothingEnabled = false;
    context.drawImage(source, 0, 0, canvas.width, canvas.height);
  }
  return new Promise((done) => canvas.toBlob(done, 'image/png'));
}

async function savePng() {
  const blob = await exactPng();
  const day = lastStats?.day ?? S.age ?? 0;
  const name = `${S.plant}-day${day}-${S.draw}${S.shapes === 'all' ? '' : `-${S.shapes}`}${S.pngScale > 1 ? `@${S.pngScale}x` : ''}.png`.replace(/[^\w.@-]+/g, '-');
  const link = h('a', { href: URL.createObjectURL(blob), download: name });
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  setStatus(`Saved ${name}`);
}

async function copyPng() {
  try {
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': exactPng() })]);
    setStatus('Copied the picture');
  } catch (error) {
    setStatus(`Couldn't copy: ${error.message}`);
  }
}

function resetView() {
  S.rotation = { x: 0, y: 0, z: 0 };
  S.zoom = 1;
  S.pan = { x: 0, y: 0 };
  viewChanged();
}

// Client (CSS) pixels to the canvas's own pixels.
function canvasPoint(canvas, event) {
  const box = canvas.getBoundingClientRect();
  return { x: ((event.clientX - box.left) / box.width) * canvas.width, y: ((event.clientY - box.top) / box.height) * canvas.height, ratio: canvas.width / box.width };
}

for (const canvas of [$('canvas'), $('compareCanvas')]) {
  let drag = null;
  canvas.addEventListener('contextmenu', (event) => event.preventDefault());
  canvas.addEventListener('pointerdown', (event) => {
    if (playing) main.endPlay();
    stopSpin();
    const pan = event.shiftKey || event.altKey || event.button === 2 || event.button === 1;
    drag = { x: event.clientX, y: event.clientY, pan };
    canvas.setPointerCapture(event.pointerId);
    canvas.classList.add(pan ? 'panning' : 'dragging');
  });
  canvas.addEventListener('pointermove', (event) => {
    if (!drag) return;
    const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
    if (!dx && !dy) return;
    drag.x = event.clientX;
    drag.y = event.clientY;
    if (drag.pan) {
      const { ratio } = canvasPoint(canvas, event);
      S.pan = { x: S.pan.x + dx * ratio, y: S.pan.y + dy * ratio };
      viewChanged();
    } else {
      // Half a degree per pixel: across, around the stem; up and down, tilting toward you.
      turn(dx * 0.5, dy * 0.5);
    }
  });
  const end = () => {
    drag = null;
    canvas.classList.remove('dragging', 'panning');
  };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);
  canvas.addEventListener('dblclick', resetView);
  // Mouse wheels and trackpad pinches (which arrive as ctrl + wheel) both zoom.
  canvas.addEventListener('wheel', (event) => {
    event.preventDefault();
    const { x, y } = canvasPoint(canvas, event);
    const speed = event.ctrlKey ? 0.01 : 0.0015;
    zoomBy(Math.exp(-event.deltaY * speed), x, y);
  }, { passive: false });
}

document.querySelector('.view-tools').addEventListener('click', (event) => {
  const action = event.target.closest('button')?.dataset.view;
  if (action === 'left') turn(-15);
  else if (action === 'right') turn(15);
  else if (action === 'in') zoomBy(1.25);
  else if (action === 'out') zoomBy(0.8);
  else if (action === 'reset') resetView();
  else if (action === 'spin') spin();
  else if (action === 'png') savePng();
  else if (action === 'copy') copyPng();
});

document.addEventListener('keydown', (event) => {
  if (event.target.closest('input, select, textarea, [contenteditable]') || event.metaKey || event.ctrlKey) return;
  const keys = { ArrowLeft: () => turn(-15), ArrowRight: () => turn(15), ArrowUp: () => turn(0, -15), ArrowDown: () => turn(0, 15),
    '+': () => zoomBy(1.25), '=': () => zoomBy(1.25), '-': () => zoomBy(0.8), 0: resetView, s: spin };
  if (keys[event.key]) {
    event.preventDefault();
    keys[event.key]();
  }
});

// ------------------------------------------------------------------ toolbar

$('plant').addEventListener('change', (event) => {
  [S.library, S.plant] = JSON.parse(event.target.value);
  S.age = null;
  baseValues = null;
  save();
  loadPlantInfo();
});
$('draw').value = S.draw;
$('draw').addEventListener('change', (event) => {
  S.draw = event.target.value;
  save();
  requestRender();
});
$('compare').checked = S.compare;
function applyCompare() {
  $('compareView').hidden = !S.compare;
  $('mainCaption').hidden = !S.compare;
  if (!S.compare) {
    head.stop();
    problems.delete('compare');
    renderProblems();
  } else if (main.alive && !head.alive) {
    startCompare();
  }
}
$('compare').addEventListener('change', (event) => {
  S.compare = event.target.checked;
  save();
  applyCompare();
});
$('manualReload').addEventListener('click', () => restartEngines('Reloading the engine…'));

// ------------------------------------------------------------------ source files

function source(file) {
  if (!sources.has(file)) {
    sources.set(file, fetch(file, { cache: 'no-store' }).then((r) => (r.ok ? r.text() : Promise.reject(new Error(`${file}: ${r.status}`)))));
  }
  return sources.get(file);
}

// Finds `find` (a string, or strings to look for one after another) and returns
// the 1-based line of the last one, or 0.
async function locate(file, find) {
  let text;
  try { text = await source(file); } catch { return { line: 0, text: '' }; }
  let at = 0;
  for (const needle of [].concat(find)) {
    const index = text.indexOf(needle, at);
    if (index < 0) return { line: 0, text };
    at = index;
  }
  return { line: text.slice(0, at).split('\n').length, text };
}

// The lines of the block starting at `line` (to its closing brace), or a few lines
// around it when it isn't the start of a block.
function excerpt(text, line, { around = 3, max = 36, mark = 'hit' } = {}) {
  const lines = text.split('\n');
  let start = line - 1, end = line - 1;
  const first = lines[start] ?? '';
  if (first.includes('{') && mark === 'hit') {
    let depth = 0, opened = false;
    for (let i = start; i < lines.length && i < start + max; i++) {
      for (const c of lines[i].replace(/\/\/.*$/, '').replace(/(['"`])(?:\\.|(?!\1).)*\1/g, '')) {
        if (c === '{') { depth++; opened = true; }
        if (c === '}') depth--;
      }
      end = i;
      if (opened && depth <= 0) break;
    }
  } else {
    start = Math.max(0, line - 1 - around);
    end = Math.min(lines.length - 1, line - 1 + around);
  }
  const pre = h('pre', { class: 'snippet' });
  for (let i = start; i <= end; i++) {
    pre.append(h('span', { class: `ln${i === line - 1 ? ` ${mark}` : ''}`, 'data-n': i + 1 }, lines[i] || ' '));
  }
  if (end - start + 1 >= max) pre.append(h('span', { class: 'ln', 'data-n': '…' }, '(continues)'));
  return pre;
}

function editorHref(file, line = 1, column = 1) {
  if (!root) return null;
  const path = `${root}/${file}`;
  switch (S.editor) {
    case 'vscode': return `vscode://file${encodeURI(path)}:${line}:${column}`;
    case 'vscodium': return `vscodium://file${encodeURI(path)}:${line}:${column}`;
    case 'cursor': return `cursor://file${encodeURI(path)}:${line}:${column}`;
    case 'zed': return `zed://file${encodeURI(path)}:${line}:${column}`;
    case 'idea': return `idea://open?file=${encodeURIComponent(path)}&line=${line}`;
    default: return null;
  }
}

async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
    setStatus(`Copied ${text}`);
  } catch {
    setStatus(text);
  }
}

// A link that opens the place in your editor, or copies "file:line" when it can't.
function openLink(label, file, line, column) {
  const href = editorHref(file, line, column);
  return h('a', {
    class: 'open', href: href ?? '#', title: href ? `Open ${file}:${line} in your editor` : `Copy ${file}:${line}`,
    onclick: (event) => {
      if (!href) { event.preventDefault(); copy(`${file}:${line}`); }
    },
  }, label);
}

function whereChip(file, line) {
  return h('span', { class: 'where', title: 'Click to copy', style: 'cursor:copy', onclick: () => copy(`${file}:${line}`) }, `${file.replace('src/model/', '')}:${line}`);
}

// A code reference that resolves its line when shown, with an expandable excerpt.
function refItem(ref) {
  const li = h('li', {}, h('span', { class: 'muted' }, '…'));
  locate(ref.file, ref.find).then(({ line, text }) => {
    if (!line) {
      li.replaceChildren(h('b', {}, ref.label), ' ', h('span', { class: 'missing' }, `not found in ${ref.file}; renamed or moved?`), ref.note ? ` · ${ref.note}` : '');
      return;
    }
    let shown = null;
    const peek = h('button', {
      class: 'peek',
      onclick: () => {
        if (shown) { shown.remove(); shown = null; peek.textContent = 'show'; return; }
        shown = excerpt(text, line);
        li.append(shown);
        peek.textContent = 'hide';
      },
    }, 'show');
    li.replaceChildren(openLink(ref.label, ref.file, line), ' ', whereChip(ref.file, line), ' ', peek, ref.note ? h('div', { class: 'muted' }, ref.note) : '');
  });
  return li;
}

// Every line in the engine that mentions a parameter's field name, best matches first.
async function findUses(path) {
  const keys = path.filter((key) => typeof key === 'string');
  const name = keys.at(-1);
  if (!name) return [];
  const pattern = new RegExp(`\\b${name.replace(/[$]/g, '\\$')}\\b`);
  const hits = [];
  for (const file of SOURCE_FILES) {
    let text;
    try { text = await source(file); } catch { continue; }
    text.split('\n').forEach((line, index) => {
      if (pattern.test(line)) hits.push({ file, line: index + 1, text: line.trim(), score: keys.slice(0, -1).filter((k) => line.includes(k)).length });
    });
  }
  return hits.sort((a, b) => b.score - a.score);
}

function usesPanel(path, extraRef) {
  const box = h('div', { class: 'uses' }, h('span', { class: 'muted' }, 'Searching…'));
  (async () => {
    const list = h('ul', { class: 'uses-list' });
    if (extraRef) list.append(refItem(extraRef));
    const hits = path ? await findUses(path) : [];
    for (const hit of hits.slice(0, 12)) {
      list.append(h('li', {}, openLink(`${hit.file.replace('src/model/', '')}:${hit.line}`, hit.file, hit.line), h('code', { class: 'line' }, hit.text)));
    }
    const notes = [];
    if (path && !hits.length) notes.push(h('p', { class: 'muted' }, `No line in src/model mentions ${path.at(-1)}. It may only be read and saved, or you renamed it.`));
    if (hits.length > 12) notes.push(h('p', { class: 'muted' }, `…and ${hits.length - 12} more. Search your editor for "${path.at(-1)}".`));
    box.replaceChildren(list, ...notes);
  })();
  return box;
}

// ------------------------------------------------------------------ knobs

const pathText = (path) => path.map((key, i) => (typeof key === 'number' ? `[${key}]` : i ? `.${key}` : key)).join('');
const toHex = (c) => `#${[c & 255, (c >> 8) & 255, (c >> 16) & 255].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
const fromHex = (hex) => {
  const n = parseInt(hex.slice(1), 16);
  return ((n >> 16) & 255) | (((n >> 8) & 255) << 8) | ((n & 255) << 16);
};

function niceStep(span, integer) {
  if (integer) return Math.max(1, Math.round(span / 300));
  const raw = span / 300;
  const power = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 5, 10].map((m) => m * power).find((s) => s >= raw) ?? raw;
}

function rangeFor(field, base) {
  let low = field.lower, high = field.upper;
  if (!(high > low)) {
    const last = String(field.path.at(-1));
    if (field.also.includes('Angles') || field.also.includes('Rotations')) [low, high] = [-180, 180];
    else if (field.unit === 'percent') [low, high] = [0, Math.max(100, base * 2)];
    else if (field.unit === 'fraction' || last.endsWith('_frn')) [low, high] = [0, Math.max(1, base * 2)];
    else [low, high] = [Math.min(0, base * 2), Math.max(base * 4, field.type === 'int' ? 10 : 1)];
  }
  return { low: Math.min(low, base), high: Math.max(high, base) };
}

function numberControl({ value, low, high, integer, onChange }) {
  const step = niceStep(high - low, integer);
  const range = h('input', { type: 'range', min: low, max: high, step, value });
  const number = h('input', { type: 'number', step: integer ? 1 : 'any', value });
  const apply = (raw, from) => {
    const v = integer ? Math.round(Number(raw)) : Number(raw);
    if (raw === '' || !Number.isFinite(v)) { number.style.outline = '1px solid var(--error)'; return; }
    number.style.outline = '';
    if (from !== number) number.value = v;
    if (from !== range) range.value = v;
    onChange(v);
  };
  range.addEventListener('input', () => apply(range.value, range));
  number.addEventListener('input', () => apply(number.value, number));
  return [range, number];
}

// "Fade to": a second colour the face shades toward, top to bottom (RasterSurface.paint).
// It's a parameter of its own (null: no fade), saved in the .pla like the colour.
function fadeControl(fade, value) {
  const id = `fade-${fade.id}`;
  const current = fade.id in overrides() ? overrides()[fade.id] : baseValues?.[fade.id] ?? null;
  const picker = h('input', {
    type: 'color', value: toHex(current ?? ((value >> 1) & 0x7f7f7f)), disabled: current == null,
    title: 'The colour at the bottom of each face',
    oninput: (e) => setOverride(fade, fromHex(e.target.value)),
  });
  const box = h('input', {
    type: 'checkbox', id, checked: current != null,
    onchange: (e) => {
      picker.disabled = !e.target.checked;
      setOverride(fade, e.target.checked ? fromHex(picker.value) : null);
    },
  });
  return h('span', { class: 'fade', title: `Shade each face from this colour at its top to a second colour at its bottom.\nSaved in the .pla as [${fade.id}] (not in the original PlantStudio).` },
    box, h('label', { for: id }, 'fade to'), picker);
}

function paramKnob(field) {
  const base = baseValues?.[field.id];
  const value = overrides()[field.id] ?? base;
  const row = h('div', { class: 'knob', 'data-id': field.id });
  const name = h('div', { class: 'name', title: `${field.hint ?? ''}${field.unit && field.unit !== '(no unit)' ? `\nUnit: ${field.unit}` : ''}` },
    h('span', {}, field.name), h('small', {}, pathText(field.path)));
  const control = h('div', { class: 'control' });
  const set = (v) => setOverride(field, v);

  if (base === undefined) {
    control.append(h('span', { class: 'readonly' }, 'not available'));
  } else if (field.type === 'tdo') {
    control.append(h('span', { class: 'readonly' }, `3D object "${base}" (edit shapes in the main app's 3D Object Editor)`));
  } else if (field.type === 'color') {
    // Hold the hex label itself: the fade controls come after it, so it isn't lastChild.
    const code = h('span', { class: 'mono muted', title: 'TColor: 0x00BBGGRR' }, `0x${value.toString(16).padStart(6, '0').toUpperCase()}`);
    const showCode = (hex) => { code.textContent = `0x${fromHex(hex).toString(16).padStart(6, '0').toUpperCase()}`; };
    control.append(h('input', { type: 'color', value: toHex(value), oninput: (e) => { showCode(e.target.value); set(fromHex(e.target.value)); } }), code);
    if (fadeFieldOf(field)) control.append(fadeControl(fadeFieldOf(field), value));
  } else if (field.type === 'bool') {
    const id = `k-${field.id}`;
    control.append(h('input', { type: 'checkbox', id, checked: !!value, onchange: (e) => set(e.target.checked) }), h('label', { for: id }, value ? 'yes' : 'no'));
    control.firstChild.addEventListener('change', (e) => { control.lastChild.textContent = e.target.checked ? 'yes' : 'no'; });
  } else if (field.type === 'enum') {
    const names = ENUMS[field.id] ?? ['0', '1', '2'];
    control.append(h('select', { onchange: (e) => set(Number(e.target.value)) },
      ...names.map((label, i) => h('option', { value: i, selected: i === value }, label))));
  } else if (field.scurve) {
    const curve = { ...value };
    const box = h('div', { class: 'curve' });
    for (const key of ['x1', 'y1', 'x2', 'y2']) {
      box.append(h('label', { title: key.startsWith('x') ? 'fraction of the time (0–1)' : 'fraction of the weight (0–1)' }, key,
        h('input', {
          type: 'number', min: 0.01, max: 0.99, step: 0.01, value: curve[key],
          oninput: (e) => {
            const v = Number(e.target.value);
            if (!(v > 0 && v < 1)) { e.target.style.outline = '1px solid var(--error)'; return; }
            e.target.style.outline = '';
            curve[key] = v;
            set({ ...curve });
          },
        })));
    }
    control.append(box);
  } else {
    const integer = field.type === 'int';
    const { low, high } = rangeFor(field, Number(base) || 0);
    control.append(...numberControl({ value, low, high, integer, onChange: set }));
    if (field.unit && field.unit !== '(no unit)') control.append(h('span', { class: 'unit' }, field.unit));
  }

  let uses = null;
  const tools = h('div', { class: 'tools' },
    h('button', {
      class: 'reset', title: `Back to the plant's value (${field.scurve ? 'curve' : field.type === 'color' ? toHex(base ?? 0) : base})`, hidden: !(field.id in overrides()),
      onclick: () => { delete overrides()[field.id]; save(); requestRender(); row.replaceWith(paramKnob(field)); updateChangedMarks(); if (field.id === 'kGeneralAgeAtMaturity') syncAge(); },
    }, '↺'),
    h('button', {
      title: 'Where is this used in the code?',
      onclick: () => {
        if (uses) { uses.remove(); uses = null; return; }
        uses = usesPanel(field.path);
        row.append(uses);
      },
    }, 'code'),
  );
  row.append(name, control, tools);
  row.classList.toggle('changed', field.id in overrides());
  return row;
}

// The lab's own settings, which aren't plant parameters.
const LAB_KNOBS = {
  overgrowthDays: {
    name: 'Extra days past maturity', small: 'plant.overgrowth.days (lab only)', type: 'number', low: 0, high: 1000, integer: true,
    get: () => S.overgrowth.days, set: (v) => { S.overgrowth.days = Math.max(0, v); syncAge(); },
    ref: { file: 'src/model/plant.js', find: '  lastDay() {', label: 'Plant.lastDay' },
  },
  overgrowthRate: {
    name: 'Daily growth past maturity', small: 'plant.overgrowth.rate, % (lab only)', type: 'number', low: 0, high: 20,
    get: () => S.overgrowth.rate, set: (v) => { S.overgrowth.rate = Math.max(0, v); },
    ref: { file: 'src/model/plant.js', find: 'newTotal *= (1 + this.overgrowth.rate)', label: 'the multiplier in Plant.nextDay' },
  },
  overgrowthMode: {
    name: 'Where extra weight goes', small: 'overgrowth.wake / .swell (lab only)', type: 'select',
    options: [['wake', 'Wake dormant buds'], ['swell', 'Swell grown parts'], ['none', 'Nowhere (it waits)']],
    get: () => S.overgrowth.mode, set: (v) => { S.overgrowth.mode = v; },
    ref: { file: 'src/model/plant.js', find: '  wakesDormantBuds() {', label: 'Plant.wakesDormantBuds' },
  },
  fps: {
    name: 'Grow animation speed', small: 'days per second', type: 'number', low: 1, high: 60, integer: true, render: false,
    get: () => S.fps, set: (v) => { S.fps = Math.max(1, v); },
  },
  paintSeconds: {
    name: 'Paint animation length', small: 'seconds for ▶ Paint (lab only)', type: 'number', low: 1, high: 60, integer: true, render: false,
    get: () => S.paintSeconds, set: (v) => { S.paintSeconds = Math.max(1, v); },
    ref: { file: 'src/model/surface.js', find: '  finish() {', label: 'RasterSurface.finish, which decides the order' },
  },
  spinSpeed: {
    name: 'Spin speed', small: 'degrees per second for Spin (or s); negative turns the other way', type: 'number', low: -360, high: 360, integer: true, render: false,
    get: () => S.spinSpeed, set: (v) => { S.spinSpeed = v; },
    ref: { file: 'src/model/plant.js', find: '  draw(turtle) {', label: 'Plant.draw, which applies the rotation' },
  },
  pngScale: {
    name: 'PNG, Copy and video scale', small: 'whole pixels per drawn pixel', type: 'select', render: false,
    options: [['1', '1× (exact size)'], ['2', '2×'], ['3', '3×'], ['4', '4×'], ['6', '6×'], ['8', '8×']],
    get: () => String(S.pngScale), set: (v) => { S.pngScale = Number(v); },
  },
  rotX: rotationKnob('x', 'Turn around the stem (X)'),
  rotY: rotationKnob('y', 'Tilt toward you (Y)'),
  rotZ: rotationKnob('z', 'Lean sideways (Z)'),
  lineWidth: {
    name: 'Outline width (boxes, frames)', small: 'options.outlineWidth, px (lab only)', type: 'number', low: 1, high: 9, integer: true,
    get: () => S.lineWidth, set: (v) => { S.lineWidth = Math.max(1, v); },
    ref: { file: 'src/model/surface.js', find: 'options.outlineWidth', label: 'RasterSurface.paint' },
  },
  gradient: {
    name: 'Fill gradient', small: 'options.fillGradient, % darker at each triangle\'s bottom; 0 is flat (lab only)', type: 'number', low: 0, high: 90, integer: true,
    get: () => S.gradient, set: (v) => { S.gradient = Math.min(90, Math.max(0, v)); },
    ref: { file: 'src/model/surface.js', find: 'options.fillGradient', label: 'RasterSurface.paint' },
  },
  bg: {
    name: 'Background', small: 'raster.clear(colour)', type: 'color',
    get: () => S.bg, set: (v) => { S.bg = v; },
  },
  zoom: {
    name: 'Zoom', small: 'scale × zoom (or scroll on the picture)', type: 'number', low: 0.1, high: 40,
    get: () => S.zoom, set: (v) => { S.zoom = Math.min(40, Math.max(0.1, v > 0 ? v : 1)); },
  },
  fit: {
    name: 'Scale', small: 'Plant.measure → frame', type: 'select',
    options: [['age', 'Fit each day (zooms out as it grows)'], ['last', 'Fixed: fit the last day']],
    get: () => S.fit, set: (v) => { S.fit = v; },
    ref: { file: 'src/model/plant.js', find: '  measure(scale, x, y) {', label: 'Plant.measure' },
  },
  size: {
    name: 'Picture size', small: 'pixels', type: 'select',
    options: [['480x360', '480 × 360'], ['640x480', '640 × 480'], ['960x720', '960 × 720'], ['1280x960', '1280 × 960']],
    get: () => S.size, set: (v) => { S.size = v; },
  },
};

function rotationKnob(axis, name) {
  return {
    name, small: `plant.${axis}Rotation, degrees`, type: 'number', low: -180, high: 180, integer: true,
    get: () => S.rotation[axis], set: (v) => { S.rotation[axis] = v; },
    ref: { file: 'src/model/plant.js', find: '  draw(turtle) {', label: 'Plant.draw' },
  };
}

const TOPIC_LAB_KNOBS = {
  age: ['overgrowthDays', 'overgrowthRate', 'overgrowthMode', 'fps'],
  growth: ['overgrowthRate', 'overgrowthMode'],
  angles: ['rotX', 'rotY', 'rotZ', 'spinSpeed'],
  draw: ['paintSeconds', 'spinSpeed', 'pngScale', 'lineWidth', 'gradient', 'bg', 'zoom', 'fit', 'size', 'rotX', 'rotY', 'rotZ'],
};

function labKnob(key) {
  const knob = LAB_KNOBS[key];
  const row = h('div', { class: 'knob lab-knob' });
  const changed = () => { save(); if (knob.render !== false) requestRender(); };
  const control = h('div', { class: 'control' });
  if (knob.type === 'number') {
    control.append(...numberControl({ value: knob.get(), low: knob.low, high: knob.high, integer: knob.integer, onChange: (v) => { knob.set(v); changed(); } }));
  } else if (knob.type === 'select') {
    control.append(h('select', { onchange: (e) => { knob.set(e.target.value); changed(); } },
      ...knob.options.map(([value, label]) => h('option', { value, selected: value === knob.get() }, label))));
  } else if (knob.type === 'color') {
    control.append(h('input', { type: 'color', value: knob.get(), oninput: (e) => { knob.set(e.target.value); changed(); } }));
  }
  let uses = null;
  const tools = h('div', { class: 'tools' }, knob.ref ? h('button', {
    title: 'Where is this in the code?',
    onclick: () => {
      if (uses) { uses.remove(); uses = null; return; }
      uses = usesPanel(null, knob.ref);
      row.append(uses);
    },
  }, 'code') : '');
  row.append(h('div', { class: 'name' }, h('span', {}, knob.name), h('small', {}, knob.small)), control, tools);
  return row;
}

// ------------------------------------------------------------------ tabs & panels

const TABS = [...TOPICS.map((topic) => ({ id: topic.id, title: topic.title })), { id: 'changes', title: 'Changes' }];

function buildTabs() {
  $('tabs').replaceChildren(...TABS.map((tab) => h('li', { role: 'tab', 'aria-selected': tab.id === S.tab ? 'true' : 'false' },
    h('button', { 'data-tab': tab.id, onclick: () => { S.tab = tab.id; save(); buildTabs(); renderPanel(); } }, tab.title))));
  updateChangedMarks();
}

function renderPanel() {
  const panel = $('panel');
  if (S.tab === 'changes') {
    panel.replaceChildren(...changesPanel());
    return;
  }
  const topic = TOPICS.find((t) => t.id === S.tab) ?? TOPICS[0];
  const parts = [h('div', { class: 'lede', html: topic.lede })];

  const labKeys = TOPIC_LAB_KNOBS[topic.id] ?? [];
  if (topic.featured || labKeys.length) {
    const box = h('fieldset', {}, h('legend', {}, 'Knobs'));
    if (!baseValues) box.append(h('p', { class: 'muted' }, 'Knobs appear once the engine has loaded the plant.'));
    else {
      box.append(h('p', { class: 'muted' }, `Changes apply to ${S.plant} only and are kept in this browser, not in the .pla file. Hover a name for its description; "code" shows where it's read.`));
      for (const key of labKeys) box.append(labKnob(key));
      for (const id of topic.featured ?? []) if (fieldById.has(id)) box.append(paramKnob(fieldById.get(id)));
      const featured = new Set(topic.featured ?? []);
      const rest = fields.filter((f) => !featured.has(f.id) && !f.id.startsWith('kState') && !f.fade
        && (f.also.some((c) => topic.categories?.includes(c)) || topic.sections?.includes(f.section)));
      if (rest.length) {
        const list = h('div');
        const search = h('input', { type: 'search', placeholder: 'Filter by name or field…' });
        const fill = () => {
          const q = search.value.toLowerCase();
          list.replaceChildren(...rest.filter((f) => !q || f.name.toLowerCase().includes(q) || pathText(f.path).toLowerCase().includes(q) || f.section.toLowerCase().includes(q)).map(paramKnob));
        };
        search.addEventListener('input', fill);
        const details = h('details', { class: 'all', ontoggle: (e) => { if (e.target.open && !list.childElementCount) fill(); } },
          h('summary', {}, `All ${rest.length} more ${[...(topic.categories ?? []), ...(topic.sections ?? [])].join(' / ').toLowerCase()} parameters`), search, list);
        box.append(details);
      }
    }
    parts.push(box);
  }

  parts.push(h('fieldset', {}, h('legend', {}, 'In the code'),
    h('p', { class: 'muted' }, root ? 'Names open the place in your editor (pick yours on the Changes tab); file:line copies.' : 'Click a name to copy its file:line.'),
    h('ul', { class: 'refs' }, ...topic.code.map(refItem))));

  if (topic.tries?.length) {
    parts.push(h('fieldset', {}, h('legend', {}, 'Try this'),
      h('p', { class: 'muted' }, 'Edit, save, and the drawing updates by itself. Undo with your editor or git (see Changes).'),
      h('ol', { class: 'tries' }, ...topic.tries.map((t) => {
        const li = h('li', {}, h('span', { html: t.text }), ' ');
        locate(t.file, t.find).then(({ line }) => { if (line) li.append(openLink('go there', t.file, line)); });
        return li;
      }))));
  }
  panel.replaceChildren(...parts);
}

function changesPanel() {
  const out = [];
  const mine = Object.entries(overrides());
  const box = h('fieldset', {}, h('legend', {}, `Parameter changes · ${S.plant ?? ''}`));
  if (!mine.length) box.append(h('p', { class: 'muted' }, 'None. Changes you make with the knobs show up here.'));
  else {
    box.append(h('table', { class: 'changes-table' }, h('tbody', {}, ...mine.map(([id, value]) => {
      const field = fieldById.get(id);
      const show = (v) => (v == null ? 'none' : field?.type === 'color' ? toHex(v) : field?.scurve ? `${v.x1} ${v.y1} ${v.x2} ${v.y2}` : String(v));
      return h('tr', {},
        h('td', {}, field?.name ?? id, h('div', { class: 'mono muted' }, field ? pathText(field.path) : 'unknown parameter')),
        h('td', { class: 'num' }, baseValues && id in baseValues ? show(baseValues[id]) : '?', ' → ', h('b', {}, show(value))),
        h('td', {}, h('button', { onclick: () => { delete overrides()[id]; save(); requestRender(); renderPanel(); updateChangedMarks(); syncAge(); } }, 'Reset')));
    }))));
    box.append(h('p', {}, h('button', { onclick: () => { S.overrides[plantKey()] = {}; save(); requestRender(); renderPanel(); updateChangedMarks(); syncAge(); } }, 'Reset all for this plant')));
  }
  box.append(saveControls(mine.length));
  const others = Object.entries(S.overrides).filter(([key, o]) => key !== plantKey() && Object.keys(o).length);
  if (others.length) box.append(h('p', { class: 'muted' }, `Other plants with changes: ${others.map(([key, o]) => `${key.split('/').pop()} (${Object.keys(o).length})`).join(', ')}.`));
  out.push(box);

  const code = h('fieldset', {}, h('legend', {}, 'Code changes since the last commit'));
  if (!root) code.append(h('p', { class: 'muted' }, 'Needs the lab server (node tools/plant-lab.mjs).'));
  else if (!codeChanges) code.append(h('p', { class: 'muted' }, 'Not a git repository, or git isn\'t available.'));
  else if (!codeChanges.length) code.append(h('p', { class: 'muted' }, 'None: src/ and data/ match the last commit.'));
  else {
    code.append(h('table', { class: 'changes-table' }, h('tbody', {}, ...codeChanges.map((c) => h('tr', {},
      h('td', {}, openLink(c.file, c.file, 1)),
      h('td', { class: 'num' }, c.untracked ? 'new file' : [h('span', { class: 'added' }, `+${c.added}`), ' ', h('span', { class: 'removed' }, `−${c.removed}`)]),
      h('td', {}, c.untracked ? '' : h('span', { class: 'cmd', title: 'Click to copy. Throws away your edits to this file.', style: 'cursor:copy', onclick: () => copy(`git checkout -- ${c.file}`) }, `git checkout -- ${c.file}`)),
    )))));
    code.append(h('p', { class: 'muted' }, 'The lab never changes your files. To see an edit: ', h('span', { class: 'cmd', style: 'cursor:copy', onclick: () => copy('git diff src') }, 'git diff src'),
      '. To undo one file, copy its checkout command; that discards your edits to it.'));
  }
  out.push(code);

  const reloads = h('fieldset', {}, h('legend', {}, 'Reloads'));
  reloads.append(reloadLog.length
    ? h('div', { class: 'log' }, ...reloadLog.slice(-40).reverse().map((entry) => h('div', { class: entry.ok ? 'ok' : 'bad' }, `${entry.time}  ${entry.ok ? 'ok ' : 'ERR'}  ${entry.file}${entry.ok ? '' : `:${entry.line}  ${entry.message}`}`)))
    : h('p', { class: 'muted' }, 'Save a file under src/ and it shows up here.'));
  out.push(reloads);

  const settings = h('fieldset', {}, h('legend', {}, 'Settings'));
  settings.append(
    h('div', { class: 'knob' }, h('div', { class: 'name' }, 'Open code in'), h('div', { class: 'control' },
      h('select', { onchange: (e) => { S.editor = e.target.value; save(); } },
        ...[['vscode', 'VS Code'], ['vscodium', 'VSCodium'], ['cursor', 'Cursor'], ['zed', 'Zed'], ['idea', 'IntelliJ / WebStorm'], ['copy', 'Nothing: copy file:line']]
          .map(([value, label]) => h('option', { value, selected: value === S.editor }, label)))), h('div')),
    h('div', { class: 'knob' }, h('div', { class: 'name', title: 'How long the engine may take before the lab stops it' }, 'Stop the engine after'), h('div', { class: 'control' },
      h('select', { onchange: (e) => { S.timeout = Number(e.target.value); save(); } },
        ...[5, 10, 30, 60, 180].map((s) => h('option', { value: s, selected: s === S.timeout }, `${s} s`)))), h('div')),
    h('div', { class: 'knob' }, h('div', { class: 'name' }, 'Everything'), h('div', { class: 'control' },
      h('button', { onclick: () => { if (confirm('Forget every parameter change and lab setting?')) { localStorage.removeItem(STORE); location.reload(); } } }, 'Reset the lab')), h('div')),
  );
  out.push(settings);
  return out;
}

// ------------------------------------------------------------------ saving and loading

// The knob changes live in this browser (localStorage) until you save them somewhere.
// The last message stays put while the panel redraws (it does after a save reloads the engine).
let saveMessage = { text: '', bad: false };
function say(text, bad = false) {
  saveMessage = { text, bad };
  const note = $('saveNote');
  if (note) { note.textContent = text; note.className = bad ? 'removed' : 'muted'; }
}

function saveControls(changed) {
  const note = h('p', { class: saveMessage.bad ? 'removed' : 'muted', id: 'saveNote' }, saveMessage.text);
  const file = h('input', { type: 'file', accept: '.pla', hidden: true, onchange: (e) => { loadPla(e.target.files[0], say); e.target.value = ''; } });
  return h('div', {},
    h('p', { class: 'muted' }, 'Knob changes are kept in this browser until you reset them. To keep them anywhere else:'),
    h('div', { class: 'field-row save-row' },
      h('button', { disabled: !changed || !root, title: root ? `Write the changed values into data/${S.library}.pla; git shows exactly what changed` : 'Needs the lab server', onclick: () => saveIntoData(say) }, `Save into data/${S.library}.pla`),
      h('button', { disabled: !changed, title: 'This plant with your changes, as a .pla you can open in PlantStudio', onclick: () => downloadPla(say) }, 'Download .pla'),
      h('button', { title: 'Turn the differences between a .pla and this plant into knob changes', onclick: () => file.click() }, 'Load from .pla…'),
      file),
    saveAsControls(),
    note);
}

// "Save as": the plant with your changes, under a name you choose, in a .pla of your own
// in data/. The same name replaces that plant in the file; a new name adds one.
const BUNDLED = ['Wildflowers', 'Garden flowers', 'Garden plants', 'Bushes and shrubs', 'Grassy plants', 'New version 2 plants', 'Strange breeder plants'];
function saveAsControls() {
  const own = groups.filter((g) => !BUNDLED.includes(g.library));
  const name = h('input', { type: 'text', value: S.plant ?? '', 'aria-label': 'Plant name', class: 'save-name' });
  const fileName = h('input', { type: 'text', value: S.saveFile, list: 'ownLibraries', 'aria-label': 'File name', class: 'save-file' });
  const hint = h('span', { class: 'muted' });
  const explain = () => {
    const library = own.find((g) => g.library === fileName.value.trim().replace(/\.pla$/i, ''));
    const n = name.value.trim();
    hint.textContent = BUNDLED.includes(fileName.value.trim()) ? 'That\'s a bundled library; pick another name.'
      : !library ? 'New file.'
      : library.plants.includes(n) ? `Replaces "${n}" in this file.` : `Adds "${n}" to this file (${library.plants.length} plant${library.plants.length === 1 ? '' : 's'} so far).`;
  };
  name.addEventListener('input', explain);
  fileName.addEventListener('input', explain);
  explain();
  return h('fieldset', { class: 'save-as' }, h('legend', {}, 'Save as a new plant'),
    h('div', { class: 'field-row save-row' },
      h('label', {}, 'Name ', name),
      h('label', {}, 'in data/', fileName, '.pla'),
      h('datalist', { id: 'ownLibraries' }, ...own.map((g) => h('option', { value: g.library }))),
      h('button', { disabled: !root, title: root ? 'Write this plant, with your changes, into that file' : 'Needs the lab server', onclick: () => saveAs(name.value, fileName.value) }, 'Save')),
    hint);
}

async function saveAs(name, fileName) {
  name = name.trim();
  fileName = fileName.trim().replace(/\.pla$/i, '');
  if (!name || !fileName) { say('Give the plant and the file a name.', true); return; }
  try {
    const out = await main.call('export', { library: S.library, plant: S.plant, overrides: { ...overrides() }, name });
    const response = await fetch('/lab/save-as', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ file: fileName, name, block: out.block, whole: out.file }) });
    if (!response.ok) throw new Error(await response.text());
    const result = await response.json();
    S.saveFile = result.library;
    // Show the saved plant: the file watcher reloads the engine, which lists the new file.
    S.library = result.library;
    S.plant = result.name;
    save();
    say(`Saved "${result.name}" into ${result.file} (${result.action}).${out.skipped.length ? ` Changes to 3D objects weren't included.` : ''} Your changes to the original are still here if you switch back.`);
  } catch (error) {
    say(`Couldn't save: ${error.message}`, true);
  }
}

async function saveIntoData(say) {
  const changes = { ...overrides() };
  try {
    const out = await main.call('export', { library: S.library, plant: S.plant, overrides: changes });
    if (!Object.keys(out.lines).length) { say('Nothing to save: 3D object changes can\'t be written from the lab.', true); return; }
    if (!confirm(`Write ${Object.keys(out.lines).length} changed value(s) into ${S.plant} in data/${S.library}.pla?\n\nUndo with: git checkout -- "data/${S.library}.pla"`)) return;
    const response = await fetch('/lab/save', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ library: S.library, plant: S.plant, lines: out.lines }) });
    if (!response.ok) throw new Error(await response.text());
    const result = await response.json();
    // The file now holds these values, so they're no longer changes. The server's file
    // watcher reloads the engine, which reads the new values as the plant's own.
    for (const id of Object.keys(out.lines)) delete overrides()[id];
    save();
    updateChangedMarks();
    renderPanel();
    say(`Saved into ${result.file}: ${result.replaced} line(s) changed${result.added ? `, ${result.added} added` : ''}${result.removed ? `, ${result.removed} removed` : ''}. See it with git diff data.`);
  } catch (error) {
    say(`Couldn't save: ${error.message}`, true);
  }
}

async function downloadPla(say) {
  try {
    const out = await main.call('export', { library: S.library, plant: S.plant, overrides: { ...overrides() } });
    const bytes = Uint8Array.from(out.file, (c) => c.charCodeAt(0) & 0xff); // windows-1252, as PlantStudio reads it
    const link = h('a', { href: URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' })), download: `${S.plant}.pla` });
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    say(`Downloaded ${S.plant}.pla${out.skipped.length ? ` (without ${out.skipped.length} change(s) to 3D objects)` : ''}.`);
  } catch (error) {
    say(`Couldn't make the file: ${error.message}`, true);
  }
}

async function loadPla(blob, say) {
  if (!blob) return;
  try {
    const text = new TextDecoder('windows-1252').decode(await blob.arrayBuffer());
    const out = await main.call('diff', { library: S.library, plant: S.plant, text });
    const n = Object.keys(out.overrides).length;
    if (Object.keys(overrides()).length && !confirm(`Replace your ${Object.keys(overrides()).length} change(s) to ${S.plant} with the ${n} from ${blob.name}?`)) return;
    S.overrides[plantKey()] = out.overrides;
    save();
    requestRender();
    updateChangedMarks();
    syncAge();
    renderPanel();
    const from = out.sameName ? out.name : `"${out.name}" (the file has no plant called ${S.plant}, so its ${out.count > 1 ? 'first' : 'only'} plant)`;
    const objects = out.objects.length ? ` Its 3D objects differ too (${out.objects.join(', ')}), which the lab can't change; save the file into data/ to see it whole.` : '';
    say(`Loaded ${from} from ${blob.name}: ${n} value(s) differ from this plant.${objects}`);
  } catch (error) {
    say(`Couldn't load ${blob.name}: ${error.message}`, true);
  }
}

// ------------------------------------------------------------------ problems

const HINTS = [
  [/Cannot read properties of (undefined|null)|is not an object|undefined is not/i, 'Something is undefined: a renamed field or method, a missing return, or a part that doesn\'t exist yet (e.g. a leaf on day 0).'],
  [/is not defined/i, 'A name that doesn\'t exist here: a typo, a variable from another function, or a missing import at the top of the file.'],
  [/is not a function/i, 'Calling something that isn\'t a function: a renamed method, or a missing export.'],
  [/Maximum call stack/i, 'Endless recursion: a function that keeps calling itself (or two that call each other).'],
  [/Invalid array length|allocation failed|out of memory/i, 'Ran out of memory: probably far too many parts, or a size that went to Infinity.'],
  [/does not provide an export named|doesn't export/i, 'An import asks for a name the other file doesn\'t export. Check the export line, or the spelling in the import.'],
  [/Unexpected token|Unexpected end of input|missing \) after|Invalid or unexpected token/i, 'A syntax error: an unbalanced bracket, a missing comma, or a stray character.'],
];
const hintFor = (message) => HINTS.find(([pattern]) => pattern.test(message))?.[1];

// The first stack frame inside the repo's code, ignoring the lab's own worker.
function repoFrame(stack, preferHead) {
  const frames = [...String(stack).matchAll(/https?:\/\/[^/\s]+\/((?:lab\/head\/)?[\w./-]+\.m?js)(?:\?[^:\s)]*)?:(\d+):(\d+)/g)]
    .map(([, file, line, column]) => ({ file, line: Number(line), column: Number(column) }));
  const inSrc = frames.filter((f) => /^(lab\/head\/)?src\//.test(f.file));
  const pick = (preferHead ? inSrc.find((f) => f.file.startsWith('lab/head/')) : inSrc.find((f) => !f.file.startsWith('lab/head/'))) ?? inSrc[0];
  return pick ?? null;
}

function engineFailed(error, which) {
  const info = error?.lab ?? { type: 'error', phase: 'page', name: error?.name, message: error?.message ?? String(error), stack: error?.stack ?? '' };
  if (info.quiet) return;
  const key = which === 'compare' ? 'compare' : info.phase === 'timeout' ? 'timeout' : 'runtime';
  problems.set(key, { ...info, which });
  setStatus(info.phase === 'timeout' ? 'The engine was stopped' : 'Error; see above the chart');
  renderProblems();
}

function renderProblems() {
  const box = $('problems');
  box.replaceChildren(...[...problems.entries()].map(([key, p]) => problemCard(key, p)));
  const broken = [...problems.keys()].some((key) => key.startsWith('syntax:') || key === 'runtime' || key === 'timeout');
  $('stage').classList.toggle('is-stale', broken);
  $('stale').hidden = !broken;
}

function locationBlock(file, line, column, mark) {
  const wrap = h('div');
  const shownFile = file.replace(/^lab\/head\//, '');
  wrap.append(h('p', {}, 'At ', openLink(`${shownFile}:${line}${column ? `:${column}` : ''}`, shownFile, line, column ?? 1),
    file.startsWith('lab/head/') ? h('span', { class: 'muted' }, ' (the last commit\'s copy)') : ''));
  source(file).then((text) => wrap.append(excerpt(text, line, { mark }))).catch(() => {});
  return wrap;
}

function problemCard(key, p) {
  if (p.warn) return h('div', { class: 'problem warn' }, h('h3', {}, p.title), h('p', {}, p.message));
  const card = h('div', { class: 'problem' });
  const retry = h('button', { onclick: () => { problems.delete(key); renderProblems(); key === 'compare' ? startCompare() : restartEngines('Trying again…'); } }, 'Try again');

  if (key.startsWith('syntax:')) {
    card.append(h('h3', {}, `Syntax error in ${p.file}${p.line ? `:${p.line}` : ''}`), h('p', { class: 'mono' }, p.message));
    if (p.line) card.append(locationBlock(p.file, p.line, p.column, 'bad'));
    else card.append(h('pre', { class: 'stack' }, p.raw));
    card.append(h('p', {}, 'This is where the parser gave up. The real mistake is often earlier: an unclosed ', h('code', {}, '{'), ' or ', h('code', {}, '('), ', or a missing comma, a few lines (or functions) above.'));
    card.append(h('p', { class: 'muted' }, 'The picture is from your last working code. Fix it and save; the lab reloads by itself.'));
    return card;
  }
  if (key === 'timeout') {
    card.append(h('h3', {}, `The engine took longer than ${S.timeout} s and was stopped`),
      h('p', {}, 'That usually means an endless loop: a ', h('code', {}, 'while'), '/', h('code', {}, 'for'), ' whose condition never changes, or growth that keeps making parts. A very branchy plant on a big day count can also just be slow.'),
      h('p', { class: 'muted' }, 'Fix and save to reload, or try again.'),
      h('div', { class: 'actions' }, retry, h('button', { onclick: () => { S.timeout = Math.max(S.timeout, 60); save(); problems.delete(key); restartEngines('Trying again with 60 s…'); } }, 'Allow 60 s and try again')));
    return card;
  }
  const titles = {
    import: 'Couldn\'t load the engine', worker: 'The engine worker failed', init: 'Couldn\'t start the engine',
    info: 'Couldn\'t read the plant', 'grow or draw': 'Error while growing or drawing', play: 'Error while growing', paint: 'Error while painting',
    async: 'Error in the engine', page: 'Error in the lab page',
  };
  const prefix = key === 'compare' ? 'Last-commit engine: ' : '';
  card.append(h('h3', {}, prefix + (titles[p.phase] ?? 'Error')), h('p', { class: 'mono' }, `${p.name && p.name !== 'Error' ? `${p.name}: ` : ''}${p.message}`));
  const hint = hintFor(p.message);
  if (hint) card.append(h('p', {}, hint));
  if (p.phase === 'import' && p.file) card.append(h('p', { class: 'muted' }, `While importing ${p.file} or a file it imports. A syntax error's exact place appears here when the lab server checks the file.`));
  const frame = repoFrame(p.stack, key === 'compare');
  if (frame) card.append(locationBlock(frame.file, frame.line, frame.column, 'bad'));
  if (p.stack) card.append(h('details', {}, h('summary', {}, 'Full stack'), h('pre', { class: 'stack' }, p.stack)));
  if (key !== 'compare') card.append(h('p', { class: 'muted' }, 'The picture is from your last working code. Fix it and save; the lab reloads by itself.'));
  card.append(h('div', { class: 'actions' }, retry));
  return card;
}

window.addEventListener('error', (event) => {
  problems.set('page', { type: 'error', phase: 'page', name: event.error?.name, message: event.message, stack: event.error?.stack ?? '' });
  renderProblems();
});

// ------------------------------------------------------------------ live reload

function setLive(state, text) {
  const live = $('live');
  live.className = `title-bar-status ${state}`;
  live.textContent = text;
}

let statusTimer = 0;
function refreshStatus() {
  clearTimeout(statusTimer);
  statusTimer = setTimeout(async () => {
    try {
      const status = await (await fetch('/lab/status', { cache: 'no-store' })).json();
      codeChanges = status.changes;
      if (S.tab === 'changes') renderPanel();
    } catch { /* server gone; the event stream reports it */ }
  }, 600);
}

function onFileChange(event) {
  sources.delete(event.file);
  sources.delete(`lab/head/${event.file}`);
  const time = new Date().toLocaleTimeString();
  reloadLog.push({ time, ...event });
  const key = `syntax:${event.file}`;
  if (!event.ok) {
    problems.set(key, event);
    renderProblems();
    setStatus(`Syntax error in ${event.file}:${event.line}`);
  } else {
    problems.delete(key);
    problems.delete('page');
    renderProblems();
    if (!syntaxBlocked()) {
      lastMainFrame = null;
      restartEngines(`Reloaded after saving ${event.file}`);
    }
  }
  if (S.tab !== 'changes') renderPanel(); // code locations may have moved
  refreshStatus();
}

function connect() {
  const events = new EventSource('/lab/events');
  events.onmessage = (message) => {
    const event = JSON.parse(message.data);
    if (event.type === 'hello') setLive('ok', 'live reload on');
    else if (event.type === 'change') onFileChange(event);
    else if (event.type === 'page') location.reload();
  };
  events.onerror = () => setLive('bad', 'server stopped? reconnecting…');
}

// ------------------------------------------------------------------ start

async function boot() {
  buildTabs();
  renderPanel();
  applyCompare();
  try {
    const response = await fetch('/lab/status', { cache: 'no-store' });
    if (!response.ok) throw new Error(String(response.status));
    const status = await response.json();
    root = status.root;
    codeChanges = status.changes;
    for (const error of status.errors) problems.set(`syntax:${error.file}`, error);
    renderProblems();
    connect();
  } catch {
    $('serverNote').hidden = false;
    setLive('off', 'no live reload');
  }
  await startEngines();
}

boot();
