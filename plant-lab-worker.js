// Runs the engine for plant-lab.html, off the page's thread. The page starts a fresh
// worker every time you save an engine file, so each one imports the code as it is
// now, and if your edit loops forever the page can stop this worker and keep going.
//
// The engine is imported from `?base=` (default: the working copy; /lab/head/ is the
// last commit, served by tools/plant-lab.mjs), so the same worker can draw both.

const BASE = new URL(self.location.href).searchParams.get('base') || './';
let LIBRARIES = ['Wildflowers', 'Garden flowers', 'Garden plants', 'Bushes and shrubs', 'Grassy plants', 'New version 2 plants', 'Strange breeder plants'];
const NEEDS = {
  'src/model/plant.js': ['parsePlantFile'],
  'src/model/params.js': ['PARAMS'],
  'src/model/turtle.js': ['Turtle', 'DRAW_MODES'],
  'src/model/surface.js': ['Raster', 'RasterSurface'],
  'src/model/support.js': ['rgb', 'calcSCurveCoeffs', 'scurve'],
  'src/model/parts.js': ['POSING'],
  'src/model/tdo.js': ['Tdo'],
};
// The plant file you opened (a snapshot, <name>.json) is this library's one plant: its
// original PlantStudio plant, renamed. The page applies the snapshot's differences from
// that original as knob changes, so the Changes tab always compares with the original.
const MINE = 'plants/';
let opened = null; // the open plant file, with its overrides worked out here

let E = null; // every export the engine files have, merged
let FIELDS = [], BY_ID = new Map();
const libraries = new Map(); // name -> plants, as parsed (never grown further)
let grown = null; // { key, plant, base, parts: [] } kept between renders
let current = 0; // id of the job that's allowed to keep running

function post(message, transfer) {
  self.postMessage(message, transfer ?? []);
}

function describe(error, phase) {
  return {
    type: 'error', phase,
    name: error?.name ?? 'Error',
    message: error?.message ?? String(error),
    stack: error?.stack ?? '',
  };
}

async function init() {
  E = {};
  for (const [file, names] of Object.entries(NEEDS)) {
    let module;
    try {
      module = await import(new URL(BASE + file, self.location.href).href);
    } catch (error) {
      // A syntax error in any file the engine imports lands here, named for the file
      // that imported it; the page also gets the exact place from the server's check.
      const failure = describe(error, 'import');
      failure.file = file;
      throw Object.assign(new Error(failure.message), { lab: failure });
    }
    for (const name of names) {
      if (!(name in module)) throw Object.assign(new Error(`${file} doesn't export "${name}" any more, and the lab needs it`), { name: 'LabError' });
    }
    Object.assign(E, module);
  }
  installPartKinds();
  // Fade colours (plant.js FADE_FIELDS) act like any other parameter; older engine code
  // (Compare with last commit) may not have them.
  FIELDS = [...E.PARAMS.filter((param) => param.type !== 'header'), ...(E.FADE_FIELDS ?? [])];
  BY_ID = new Map(FIELDS.map((param) => [param.id, param]));
  // The lab server lists every .pla in data/; without it, the bundled seven.
  try {
    const response = await fetch(new URL('/lab/libraries', self.location.href), { cache: 'no-store' });
    if (response.ok) LIBRARIES = await response.json();
  } catch { /* no server */ }
  const groups = [];
  for (const name of LIBRARIES) {
    const plants = await library(name);
    groups.push({ library: name, plants: plants.map((plant) => plant.name) });
  }
  libraries.set(MINE, []);
  return {
    groups,
    fields: FIELDS.map(({ id, name, type, path, unit, hint, lower, upper, also, section, scurve, def, fade, of }) =>
      ({ id, name, type, path, unit, hint, lower, upper, also: also ?? [], section, scurve: !!scurve, def, fade: !!fade, of })),
  };
}

// Plant files always come from the working copy, so the comparison is code against code.
async function library(name) {
  if (!libraries.has(name)) {
    const response = await fetch(new URL(`data/${encodeURIComponent(name)}.pla`, self.location.href), { cache: 'no-store' });
    if (!response.ok) throw new Error(`Couldn't load data/${name}.pla (${response.status})`);
    const text = new TextDecoder('windows-1252').decode(await response.arrayBuffer());
    libraries.set(name, E.parsePlantFile(text).plants);
  }
  return libraries.get(name);
}

// A snapshot becomes its original plant (or, if that's gone, the first PlantStudio plant)
// under the snapshot's name, and its values that differ from that plant become overrides.
// The page sends the file it opened ({ name, data }); back come its overrides.
async function openFile(job) {
  const snap = { ...job.data, name: job.name };
  libraries.set(MINE, []);
  await loadSnapshot(snap);
  opened = snap;
  grown = null; // another file may have had the same name
  const { source, orphan, overrides, unknown, view, parts, time, output } = snap;
  return { source, orphan, overrides, unknown, settings: { view, parts, time, output } };
}

async function loadSnapshot(snap) {
  const source = snap.source ?? {};
  let base = null;
  try { base = (await library(source.library)).find((plant) => plant.name === source.plant); } catch { /* library gone */ }
  snap.orphan = !base;
  base ??= (await library(LIBRARIES[0]))[0];
  const plant = base.copy();
  plant.name = snap.name;
  snap.source = { library: source.library, plant: source.plant };
  snap.overrides = {};
  snap.unknown = [];
  for (const [id, value] of Object.entries(snap.plant ?? {})) {
    const param = BY_ID.get(id);
    if (!param) { snap.unknown.push(id); continue; }
    let ours;
    try { ours = fullValue(param, base.get(param)); } catch { continue; }
    if (JSON.stringify(ours) !== JSON.stringify(value)) snap.overrides[id] = value;
  }
  snap.base = { library: snap.orphan ? LIBRARIES[0] : source.library, plant: base.name };
  libraries.get(MINE).push(plant);
}

async function findPlant(job) {
  const plants = await library(job.library);
  const plant = plants.find((each) => each.name === job.plant);
  if (!plant) throw new Error(`No plant "${job.plant}" in ${job.library}`);
  return plant;
}

// Every parameter as plain JSON, 3D objects included (points and triangles), for snapshots.
function fullValue(param, value) {
  if (param.type === 'tdo') return { name: value.name, points: value.points, triangles: value.triangles, origin: value.originPointIndex };
  return plainValue(param, value);
}

function tdoFrom(value) {
  const tdo = new E.Tdo(value.name ?? '');
  tdo.points = (value.points ?? []).map((p) => [...p]);
  tdo.triangles = (value.triangles ?? []).map((t) => [...t]);
  tdo.originPointIndex = value.origin ?? 0;
  return tdo;
}

// The plant with the knob changes in, as a snapshot's plant: every parameter's value.
async function snapshotPlant(job) {
  const plant = (await findPlant(job)).copy();
  applyOverrides(plant, job.overrides);
  const values = {};
  for (const param of FIELDS) {
    try { values[param.id] = fullValue(param, plant.get(param)); } catch { /* path gone */ }
  }
  return { values, source: job.library === MINE && opened ? opened.source : { library: job.library, plant: job.plant } };
}

function plainValue(param, value) {
  if (param.fade) return value ?? null; // null: no fade
  if (param.type === 'tdo') return value?.name ?? '';
  if (param.scurve) return { x1: value.x1, y1: value.y1, x2: value.x2, y2: value.y2 };
  return value;
}

async function plantInfo(job) {
  const plant = await findPlant(job);
  const values = {};
  for (const param of FIELDS) {
    try { values[param.id] = plainValue(param, plant.get(param)); } catch { /* path gone */ }
  }
  return { values, maturity: plant.pGeneral.ageAtMaturity };
}

// ------------------------------------------------------------------ saving and loading

// ------------------------------------------------------------------ growing

function applyOverrides(plant, overrides) {
  const skipped = [];
  for (const [id, value] of Object.entries(overrides ?? {})) {
    const param = BY_ID.get(id);
    if (!param) { skipped.push(id); continue; }
    if (param.type === 'tdo') {
      if (value && typeof value === 'object') plant.set(param, tdoFrom(value)); // from a snapshot
      continue;
    }
    plant.set(param, param.scurve ? { ...plant.get(param), ...value } : value);
  }
  const g = plant.pGeneral;
  g.ageAtWhichFloweringStarts = Math.min(g.ageAtWhichFloweringStarts, g.ageAtMaturity);
  for (const curve of [g.growthSCurve, plant.pFruit.sCurveParams, plant.pLeaf.sCurveParams]) E.calcSCurveCoeffs(curve);
  return skipped;
}

const growthKey = (job) => JSON.stringify([job.library, job.plant, job.overrides, job.overgrowth]);

async function plantFor(job) {
  const key = growthKey(job);
  if (grown?.key !== key) {
    const plant = (await findPlant(job)).copy();
    const skipped = applyOverrides(plant, job.overrides);
    const { days, rate, mode } = job.overgrowth;
    Object.assign(plant.overgrowth, { days, rate: rate / 100, swell: mode === 'swell', wake: mode === 'wake' });
    plant.reset();
    grown = { key, plant, skipped, parts: [0], fits: new Map() };
  }
  return grown;
}

// Grows forward from where the plant is when it can, and from day 0 when it has to.
function growTo(state, age) {
  const { plant } = state;
  const target = Math.max(0, Math.min(age, plant.lastDay()));
  if (target < plant.age) plant.reset();
  while (plant.age < target) {
    plant.nextDay();
    state.parts[plant.age] = plant.partsCreated;
  }
}

// The weight the plant aims for each day, from Plant.nextDay's own formula.
function targetCurve(plant) {
  const g = plant.pGeneral, out = [];
  for (let day = 0; day <= plant.lastDay(); day++) {
    let total = Math.max(0, Math.min(100, 100 * E.scurve(day / g.ageAtMaturity, g.growthSCurve.c1, g.growthSCurve.c2)));
    const past = day - g.ageAtMaturity + 1;
    if (past > 0) total *= (1 + plant.overgrowth.rate) ** past;
    out.push(Number.isFinite(total) ? total : 0);
  }
  return out;
}

// ------------------------------------------------------------------ drawing

const rasters = new Map();
function rasterFor(width, height) {
  const key = `${width}x${height}`;
  if (!rasters.has(key)) {
    const raster = new E.Raster(width, height);
    const surface = new E.RasterSurface(raster);
    rasters.set(key, { raster, surface, turtle: new E.Turtle(surface) });
  }
  return rasters.get(key);
}

// The frame that fits the plant, measured unturned, so turning it in the viewer keeps
// its base and scale where they are instead of refitting at every angle.
function frameFor(plant, job) {
  const turned = [plant.xRotation, plant.yRotation, plant.zRotation];
  plant.xRotation = plant.yRotation = plant.zRotation = 0;
  let b;
  try { b = plant.measure(1, 0, 0); } finally { [plant.xRotation, plant.yRotation, plant.zRotation] = turned; }
  const width = Math.max(1, b.right - b.left), height = Math.max(1, b.bottom - b.top);
  const scale = Math.min(job.width / width, job.height / height) * 0.9;
  return { scale, x: (job.width - width * scale) / 2 - b.left * scale, y: (job.height - height * scale) / 2 - b.top * scale };
}

// Zoom keeps the middle of the picture in place; pan then moves it, in pixels.
function viewed(frame, job) {
  const zoom = job.zoom || 1, cx = job.width / 2, cy = job.height / 2;
  const pan = job.pan ?? { x: 0, y: 0 };
  return { scale: frame.scale * zoom, x: cx - (cx - frame.x) * zoom + pan.x, y: cy - (cy - frame.y) * zoom + pan.y };
}

// With "fit the last day", the frame is measured once on a copy grown all the way.
function fixedFrame(state, job) {
  const key = JSON.stringify([job.width, job.height]);
  if (!state.fits.has(key)) {
    const probe = state.plant.copy();
    probe.overgrowth = { ...state.plant.overgrowth };
    probe.setAge(probe.lastDay());
    state.fits.set(key, frameFor(probe, job));
  }
  return state.fits.get(key);
}

const hex = (text) => {
  const n = parseInt(String(text).replace('#', ''), 16) || 0;
  return E.rgb(n >> 16, n >> 8, n);
};

// Counts parts as they draw, by wrapping each part class's draw method for one pass.
function countingDraws(run) {
  const counts = {};
  const targets = [['Internode', 'draw', 'stems'], ['Leaf', 'drawWithDirection', 'leaves'], ['Meristem', 'draw', 'buds'],
    ['Inflorescence', 'draw', 'inflorescences'], ['FlowerFruit', 'draw', 'flowers & fruit']];
  const restore = [];
  for (const [cls, method, label] of targets) {
    const proto = E[cls]?.prototype;
    if (!proto || typeof proto[method] !== 'function') continue;
    const original = proto[method];
    counts[label] = 0;
    proto[method] = function (...args) { counts[label]++; return original.apply(this, args); };
    restore.push(() => { proto[method] = original; });
  }
  try { run(); } finally { restore.forEach((undo) => undo()); }
  return counts;
}

function draw(state, job) {
  const { plant } = state;
  plant.xRotation = job.rotation.x; plant.yRotation = job.rotation.y; plant.zRotation = job.rotation.z;
  const frame = viewed(job.fit === 'last' ? fixedFrame(state, job) : frameFor(plant, job), job);
  const { raster, surface, turtle } = rasterFor(job.width, job.height);
  const background = hex(job.bg);
  const options = { ...E.DRAW_MODES[job.draw], ...(job.lineWidth > 1 ? { outlineWidth: job.lineWidth } : {}), ...(job.gradient > 0 ? { fillGradient: job.gradient / 100 } : {}) };
  raster.smooth = !!job.smooth;
  let lines = 0, triangles = 0;
  const drawLine = surface.drawLine, drawTriangle = surface.drawTriangle;
  surface.drawLine = function (...args) { lines++; return drawLine.apply(this, args); };
  // "Show" in the toolbar: skip lines or triangles at paint time, after sorting, so the
  // ones that are painted land exactly where they would in the whole picture.
  const keep = keeps(job);
  if (keep) {
    const paint = surface.paint;
    surface.paint = function (item) { if (keep(item)) paint.call(this, item); };
  }
  surface.drawTriangle = function (...args) { triangles++; return drawTriangle.apply(this, args); };
  const started = performance.now();
  let counts;
  try {
    raster.clear(background);
    raster.owner = 1; // marks the plant's pixels
    E.POSING.drawingForOutput = true;
    counts = countingDraws(() => plant.drawOn(turtle, options, frame.scale, frame.x, frame.y));
  } finally {
    E.POSING.drawingForOutput = false;
    raster.owner = 0;
    delete surface.drawLine;
    delete surface.drawTriangle;
    delete surface.paint;
  }
  const drawMs = performance.now() - started;
  const pixels = raster.pixels.slice();
  let painted = 0; // a sample of pixels the plant covers, to notice an empty drawing
  for (let i = 0; i < pixels.length; i += 7) if (raster.owners[i]) painted++;
  return {
    pixels, width: job.width, height: job.height, drawMs, frame,
    stats: {
      day: plant.age, lastDay: plant.lastDay(), maturity: plant.pGeneral.ageAtMaturity,
      partsCreated: plant.partsCreated, biomass: plant.totalBiomass_pctMPB,
      lines, triangles, counts, painted, skipped: state.skipped,
    },
  };
}

async function render(job, id) {
  const state = await plantFor(job);
  const started = performance.now();
  growTo(state, job.age);
  const growMs = performance.now() - started;
  const out = draw(state, job);
  post({
    type: 'frame', id, width: out.width, height: out.height, pixels: out.pixels.buffer,
    stats: { ...out.stats, growMs, drawMs: out.drawMs },
    curve: targetCurve(state.plant), parts: state.parts,
  }, [out.pixels.buffer]);
}

async function play(job, id) {
  const state = await plantFor(job);
  growTo(state, job.from ?? 0);
  const curve = targetCurve(state.plant);
  const delay = 1000 / Math.max(1, job.fps || 24);
  while (current === id) {
    const started = performance.now();
    const out = draw(state, job);
    post({
      type: 'frame', id, playing: true, width: out.width, height: out.height, pixels: out.pixels.buffer,
      stats: { ...out.stats, growMs: 0, drawMs: out.drawMs }, curve, parts: state.parts,
      rotationX: job.spin ? job.rotation.x : null,
    }, [out.pixels.buffer]);
    // Spinning while growing: turn by the spin speed for each day's frame.
    if (job.spin) job.rotation.x = ((((job.rotation.x + job.spin / Math.max(1, job.fps || 24)) + 180) % 360) + 360) % 360 - 180;
    if (state.plant.age >= state.plant.lastDay()) break;
    growTo(state, state.plant.age + 1);
    await new Promise((wake) => setTimeout(wake, Math.max(0, delay - (performance.now() - started))));
  }
  if (current === id) post({ type: 'done', id });
}

// ------------------------------------------------------------------ painting, shape by shape

// Lists what the engine would paint, in its order, without painting it: surface.paint is
// swapped for a recorder, and the plant draws through your own Turtle and finish(), so an
// edit to the sort or the draw modes shows up here too. The walk order is the same shapes
// in the order the turtle made them.
function recordShapes(plant, options, frame, surface, turtle) {
  const engine = [];
  let walk = null;
  surface.paint = (item) => engine.push(item);
  const finish = surface.finish;
  surface.finish = function () {
    walk = this.recording ? this.primitives.slice() : engine.slice();
    return finish.call(this);
  };
  try {
    plant.drawOn(turtle, options, frame.scale, frame.x, frame.y);
  } finally {
    delete surface.paint;
    delete surface.finish;
  }
  return { engine, walk: walk ?? engine.slice(), sorted: !!surface.options?.sortPolygons };
}

// Which shapes get painted: stems are lines, 3D objects (leaves, petals, boxes) triangles.
// ------------------------------------------------------------------ which part drew what

// Every line and triangle is tagged with the part of the plant that drew it, in the
// program's own terms (the sections and 3D objects of a .pla), so the lab can leave some
// out. Parts can't simply be skipped: the turtle has to walk through them, or everything
// beyond would move. So the draw methods are wrapped to keep a stack of "what's drawing
// now", RasterSurface stamps each primitive with the top of it, and painting skips the
// hidden kinds. The engine files are untouched.
const PETAL_LAYERS = { 3: 'petals1', 4: 'petals2', 5: 'petals3', 6: 'petals4', 7: 'petals5', 8: 'sepals' };
const kindStack = [];
const currentKind = () => {
  for (let i = kindStack.length - 1; i >= 0; i--) if (typeof kindStack[i] === 'string') return kindStack[i];
  return 'other';
};

function installPartKinds() {
  const wrap = (cls, method, kindFor) => {
    const proto = E[cls]?.prototype;
    if (!proto || typeof proto[method] !== 'function') return;
    const original = proto[method];
    proto[method] = function (...args) {
      const kind = kindFor.apply(this, args);
      if (kind === undefined) return original.apply(this, args);
      kindStack.push(kind);
      try { return original.apply(this, args); } finally { kindStack.pop(); }
    };
  };
  wrap('Internode', 'drawInternode', () => 'internodes');
  wrap('Internode', 'drawRootTop', () => 'rootTop');
  wrap('Leaf', 'drawWithDirection', () => 'petioles'); // the stalk; blades and stipules push their own
  wrap('Leaf', 'drawStipule', () => 'stipules');
  wrap('Leaf', 'drawLeafOrLeaflet', function () { return this.isSeedlingLeaf ? 'seedlingLeaves' : 'leaves'; });
  wrap('Meristem', 'draw', () => 'meristems');
  wrap('Inflorescence', 'draw', () => 'inflorStalks');
  wrap('Inflorescence', 'drawBracts', () => 'bracts');
  wrap('Inflorescence', 'drawFlower', () => 'pedicels'); // the pedicel; the flower pushes its own
  wrap('FlowerFruit', 'draw', function () { return this.stage >= 3 ? 'fruit' : this.stage === 1 ? 'buds' : 'petals1'; });
  // drawFlower draws pistils and stamens, then one circle of 3D objects per layer.
  wrap('FlowerFruit', 'drawFlower', () => ({ layer: 3 }));
  wrap('FlowerFruit', 'drawWhorl', function (asOpening, count, length, width, color, taper, params) {
    return params === this.params.tdoParams[1] ? 'styles' : 'filaments';
  });
  wrap('FlowerFruit', 'drawCircleOfTdos', function () {
    const top = kindStack[kindStack.length - 1];
    if (top === 'styles') return 'stigmas';
    if (top === 'filaments') return 'anthers';
    if (top && typeof top === 'object') return PETAL_LAYERS[top.layer++] ?? 'other';
    return undefined;
  });
  const surface = E.RasterSurface?.prototype;
  for (const method of ['drawLine', 'drawTriangle']) {
    const original = surface?.[method];
    if (typeof original !== 'function') continue;
    surface[method] = function (...args) {
      const kind = currentKind();
      const item = original.apply(this, args);
      if (item) item.kind = kind;
      return item;
    };
  }
}

// Which shapes get painted: stems are lines, 3D objects (leaves, petals, boxes) triangles,
// and any part kinds unticked under "Parts". A shape painted straight away (no sorting) is
// painted while its part is still drawing, before it's stamped, so it reads the stack.
const keeps = (job) => {
  const hidden = new Set(job.hidden ?? []);
  const shape = job.shapes === 'lines' ? (item) => item.isLine : job.shapes === 'triangles' ? (item) => !item.isLine : null;
  if (!hidden.size) return shape;
  return (item) => (!shape || shape(item)) && !hidden.has(item.kind ?? currentKind());
};

async function paintShapes(job, id) {
  const state = await plantFor(job);
  growTo(state, job.age);
  const { plant } = state;
  plant.xRotation = job.rotation.x; plant.yRotation = job.rotation.y; plant.zRotation = job.rotation.z;
  const frame = viewed(job.fit === 'last' ? fixedFrame(state, job) : frameFor(plant, job), job);
  const { raster, surface, turtle } = rasterFor(job.width, job.height);
  const options = { ...E.DRAW_MODES[job.draw], ...(job.lineWidth > 1 ? { outlineWidth: job.lineWidth } : {}), ...(job.gradient > 0 ? { fillGradient: job.gradient / 100 } : {}) };
  let shapes;
  E.POSING.drawingForOutput = true;
  try { shapes = recordShapes(plant, options, frame, surface, turtle); } finally { E.POSING.drawingForOutput = false; }
  const keep = keeps(job);
  const ordered = job.order === 'walk' ? shapes.walk : shapes.engine;
  const list = keep ? ordered.filter(keep) : ordered;
  const highlight = job.highlight ? hex(job.highlight) : null;
  surface.options = options; // paint() reads these; recording left them set, but be sure
  raster.smooth = !!job.smooth;

  const frames = Math.max(1, Math.round((job.seconds || 4) * 60));
  const step = Math.max(1, Math.ceil(list.length / frames));
  const delay = 1000 / 60;
  raster.clear(hex(job.bg));
  let i = 0;
  while (current === id) {
    const started = performance.now();
    const batch = list.slice(i, i + step);
    for (const item of batch) surface.paint(item);
    i += batch.length;
    const pixels = raster.pixels.slice();
    // Outline the shapes just painted in the highlight colour, on the copy only.
    if (highlight != null && i < list.length) {
      const saved = raster.pixels;
      raster.pixels = pixels;
      for (const item of batch) {
        const p = item.points.map(([x, y]) => [Math.round(x), Math.round(y)]);
        for (let k = 0; k < p.length; k++) {
          const a = p[k], b = p[(k + 1) % p.length];
          if (p.length === 2 && k === 1) break;
          raster.line(a[0], a[1], b[0], b[1], highlight, 2);
        }
      }
      raster.pixels = saved;
    }
    const last = batch[batch.length - 1];
    post({
      type: 'frame', id, playing: true, width: job.width, height: job.height, pixels: pixels.buffer,
      paint: {
        done: i, total: list.length, order: job.order, sorted: shapes.sorted,
        lines: list.filter((item) => item.isLine).length,
        last: last ? { kind: last.isLine ? 'line' : 'triangle', z: last.zForSorting, object: last.tdo?.name ?? '' } : null,
      },
    }, [pixels.buffer]);
    if (i >= list.length) break;
    await new Promise((wake) => setTimeout(wake, Math.max(0, delay - (performance.now() - started))));
  }
  if (current === id) post({ type: 'done', id });
}

// ------------------------------------------------------------------ messages

self.onmessage = async ({ data }) => {
  const { type, id, job } = data;
  current = id ?? current;
  let phase = type;
  try {
    if (type === 'init') post({ type: 'ready', id, ...(await init()) });
    else if (type === 'info') post({ type: 'info', id, ...(await plantInfo(job)) });
    else if (type === 'render') await render(job, id);
    else if (type === 'play') await play(job, id);
    else if (type === 'paint') await paintShapes(job, id);
    else if (type === 'snapshot') post({ type: 'snapshot', id, ...(await snapshotPlant(job)) });
    else if (type === 'open') post({ type: 'open', id, ...(await openFile(job)) });
    else if (type === 'stop') current = -1;
  } catch (error) {
    if (type === 'render' || type === 'play' || type === 'paint') grown = null; // don't keep a half-grown plant
    phase = type === 'render' ? 'grow or draw' : type === 'play' ? 'play' : type === 'paint' ? 'paint' : phase;
    post({ ...(error.lab ?? describe(error, phase)), id });
  }
};

self.addEventListener('unhandledrejection', (event) => post({ ...describe(event.reason, 'async'), id: current }));
