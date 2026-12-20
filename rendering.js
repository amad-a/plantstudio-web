// The live examples on rendering.html. Every picture comes from the engine in src/model,
// run on the bundled plant libraries; nothing here re-implements growing or drawing. The
// page only records what the engine produces (lines and triangles, in walk order) so it can
// show the steps in between. Code excerpts are read from the source files when it loads.

import { parsePlantFile, plantToText } from './src/model/plant.js';
import { Internode, Leaf, Meristem, Inflorescence, FlowerFruit, POSING } from './src/model/parts.js';
import { Turtle, DRAW_MODES } from './src/model/turtle.js';
import { Raster, RasterSurface, quicksort } from './src/model/surface.js';
import { rgb } from './src/model/support.js';
import { fitPlant } from './src/ui/thumbnail.js';
import { exportPlantsToObj } from './src/model/export.js';

const LIBRARIES = ['Garden flowers', 'Wildflowers', 'Garden plants', 'Bushes and shrubs', 'Grassy plants', 'New version 2 plants', 'Strange breeder plants'];
const decoder = new TextDecoder('windows-1252');
const $ = (id) => document.getElementById(id);
const WHITE = rgb(255, 255, 255), RED = rgb(220, 0, 0), MAGENTA = rgb(255, 0, 255);
const fmt = (n, digits = 1) => Number(n).toFixed(digits);

// ------------------------------------------------------------------ plants

const plants = []; // { key, name, library, plant }, each grown to maturity

async function loadPlants() {
  const files = await Promise.all(LIBRARIES.map(async (library) => {
    const response = await fetch(`data/${encodeURIComponent(library)}.pla`);
    return { library, file: parsePlantFile(decoder.decode(await response.arrayBuffer())) };
  }));
  for (const { library, file } of files) {
    for (const plant of file.plants) {
      plant.setAge(plant.pGeneral.ageAtMaturity);
      plants.push({ key: `${library}/${plant.name}`, name: plant.name, library, plant });
    }
  }
}

const plantByKey = (key) => plants.find((entry) => entry.key === key)?.plant;

function fillPlantSelect(select, defaultName) {
  for (const library of LIBRARIES) {
    const group = document.createElement('optgroup');
    group.label = library;
    for (const entry of plants.filter((e) => e.library === library)) group.append(new Option(entry.name, entry.key));
    select.append(group);
  }
  select.value = plants.find((entry) => entry.name === defaultName)?.key ?? plants[0].key;
}

// A grown copy, so a demo can turn or move it without touching the shared plant.
function grownCopy(base, day = base.pGeneral.ageAtMaturity) {
  const plant = base.copy();
  plant.setAge(day);
  return plant;
}

function bindRange(input, format = (v) => v) {
  const output = input.parentElement.querySelector('output');
  const show = () => { if (output) output.textContent = format(Number(input.value)); };
  input.addEventListener('input', show);
  show();
  return show;
}

// ------------------------------------------------------------------ code excerpts

const sources = new Map();

async function fillExcerpts() {
  for (const pre of document.querySelectorAll('pre.code')) {
    const file = pre.dataset.file;
    if (!sources.has(file)) sources.set(file, fetch(file).then((r) => r.text()));
    const lines = (await sources.get(file)).split('\n');
    const from = pre.dataset.from;
    const to = pre.dataset.to;
    const start = lines.findIndex((line) => line === from);
    if (start < 0) {
      pre.textContent = `(couldn't find "${from.trim()}" in ${file})`;
      continue;
    }
    const indentOf = (line) => line.match(/^\s*/)[0].length;
    let end;
    if (to) {
      end = lines.findIndex((line, i) => i > start && line.startsWith(to));
    } else {
      const indent = indentOf(from);
      end = lines.findIndex((line, i) => i > start && line.trim().startsWith('}') && indentOf(line) === indent) + 1;
    }
    let body = lines.slice(start, end);
    while (body.length && !body.at(-1).trim()) body.pop();
    const cut = Boolean(to);
    const common = Math.min(...body.filter((line) => line.trim()).map(indentOf));
    body = body.map((line) => line.slice(common));
    pre.textContent = '';
    const label = document.createElement('a');
    label.className = 'file';
    label.href = file;
    label.textContent = `${file}, line ${start + 1}`;
    pre.append(label);
    for (const line of body) {
      const comment = line.indexOf('//');
      if (comment >= 0 && !line.slice(0, comment).includes("'")) {
        pre.append(line.slice(0, comment));
        const span = document.createElement('span');
        span.className = 'comment';
        span.textContent = line.slice(comment);
        pre.append(span);
      } else {
        pre.append(line);
      }
      pre.append('\n');
    }
    if (cut) {
      const more = document.createElement('span');
      more.className = 'more';
      more.textContent = '  …';
      pre.append(more);
    }
  }
}

// ------------------------------------------------------------------ drawing helpers

const painters = new WeakMap();
function painterFor(canvas) {
  let p = painters.get(canvas);
  if (!p || p.raster.width !== canvas.width || p.raster.height !== canvas.height) {
    const raster = new Raster(canvas.width, canvas.height);
    const surface = new RasterSurface(raster);
    p = { raster, surface, turtle: new Turtle(surface) };
    painters.set(canvas, p);
  }
  return p;
}

function show(canvas, raster) {
  const pixels = new Uint8ClampedArray(raster.pixels.slice().buffer);
  canvas.getContext('2d').putImageData(new ImageData(pixels, raster.width, raster.height), 0, 0);
}

const frameFor = (plant, canvas, margin = 1) => {
  const fit = fitPlant(plant, canvas.width, canvas.height);
  if (margin === 1) return fit;
  const cx = canvas.width / 2, cy = canvas.height / 2;
  return { scale: fit.scale * margin, x: cx + (fit.x - cx) * margin, y: cy + (fit.y - cy) * margin };
};

// Draws a plant the way PlantStudio does (drawOn: reset, walk, sort, paint).
function drawPlant(canvas, plant, frame, mode = 'solids') {
  const { raster, turtle } = painterFor(canvas);
  raster.clear(WHITE);
  raster.owner = 1;
  POSING.drawingForOutput = true;
  try {
    plant.drawOn(turtle, DRAW_MODES[mode], frame.scale, frame.x, frame.y);
  } finally {
    POSING.drawingForOutput = false;
    raster.owner = 0;
  }
  show(canvas, raster);
  return raster;
}

// Which part is drawing right now, so each recorded shape can say who made it. The draw
// methods are wrapped once, on this page only; the engine files are untouched.
const kindStack = [];
function tagKinds() {
  const wrap = (cls, method, kind) => {
    const proto = cls.prototype, original = proto[method];
    proto[method] = function (...args) {
      kindStack.push(typeof kind === 'function' ? kind.call(this) : kind);
      try { return original.apply(this, args); } finally { kindStack.pop(); }
    };
  };
  wrap(Internode, 'drawInternode', 'stem (internode)');
  wrap(Internode, 'drawRootTop', 'root top');
  wrap(Leaf, 'drawWithDirection', function () { return this.isSeedlingLeaf ? 'seedling leaf' : 'leaf'; });
  wrap(Meristem, 'draw', 'meristem');
  wrap(Inflorescence, 'draw', 'inflorescence');
  wrap(FlowerFruit, 'draw', function () { return this.stage >= 3 ? 'fruit' : 'flower'; });
}

// Runs the walk with the surface recording instead of painting, and returns the shapes in
// the order the turtle made them, each with who made it and the turtle's stack depth.
function record(plant, frame, mode = 'solids') {
  const raster = new Raster(4, 4);
  const surface = new RasterSurface(raster);
  const turtle = new Turtle(surface);
  const options = DRAW_MODES[mode];
  let order = 0;
  const tag = (item) => {
    if (item) Object.assign(item, { kind: kindStack.at(-1) ?? 'other', depth: turtle.depth, order: order++ });
    return item;
  };
  const drawLine = surface.drawLine.bind(surface), drawTriangle = surface.drawTriangle.bind(surface);
  surface.drawLine = (...args) => tag(drawLine(...args));
  surface.drawTriangle = (...args) => tag(drawTriangle(...args));
  POSING.drawingForOutput = true;
  try {
    turtle.reset(options, frame.scale, frame.x, frame.y);
    surface.recording = true; // even in modes that normally paint straight away
    plant.draw(turtle);
  } finally {
    POSING.drawingForOutput = false;
  }
  return { walk: surface.primitives, options };
}

// Copies of the shapes with the sort keys finish() would give them: their own depth, or,
// for a 3D object sorted as one item, the object's depth plus a hundredth of their own.
// (Read once the whole plant is drawn, as finish() does.)
function keyed(list, asOneItem, offset = 0) {
  return list.map((item) => ({
    ...item,
    zForSorting: offset + (asOneItem && !item.isLine && item.tdo ? item.tdo.zForSorting + item.zForSorting * 0.01 : item.zForSorting),
  }));
}
function sorted(list) {
  const out = list.slice();
  quicksort(out, 0, out.length - 1);
  return out;
}

// Paints a list of recorded shapes with the engine's own paint().
function paintList(canvas, list, options, { count = list.length, recolor, after } = {}) {
  const { raster, surface } = painterFor(canvas);
  surface.options = options;
  raster.smooth = false;
  raster.clear(WHITE);
  for (let i = 0; i < count; i++) surface.paint(recolor ? recolor(list[i]) : list[i]);
  after?.(raster);
  show(canvas, raster);
  return raster;
}

// ------------------------------------------------------------------ 1. the model

const CLASS_OF = (part) => (part instanceof Internode ? 'internode' : part instanceof Leaf ? 'leaf' : part instanceof Meristem ? 'meristem'
  : part instanceof Inflorescence ? 'inflorescence' : part instanceof FlowerFruit ? (part.stage >= 3 ? 'fruit' : 'flower') : 'other');
const STAGES = ['', 'flower bud', 'open flower', 'unripe fruit', 'ripe fruit'];

function describe(part) {
  const base = `#${part.partID} · ${part.age} d`;
  if (part instanceof Internode) return `Internode ${base} · biomass ${fmt(part.liveBiomass, 3)}`;
  if (part instanceof Leaf) return `Leaf${part.isSeedlingLeaf ? ' (seedling)' : ''} ${base}${part.hasFallenOff ? ' · fallen off' : ''}`;
  if (part instanceof Meristem) {
    const flags = [part.isApical ? 'apical' : 'axillary', part.isActive ? 'active' : 'dormant', part.isReproductive ? 'reproductive' : ''].filter(Boolean).join(', ');
    return `Meristem ${base} (${flags})`;
  }
  if (part instanceof Inflorescence) return `Inflorescence ${base} · ${part.flowers.length} flowers`;
  if (part instanceof FlowerFruit) return `${STAGES[part.stage] ?? 'flower'} ${base}${part.hasFallenOff ? ' · fallen' : ''}`;
  return `${part.constructor.name} ${base}`;
}

function setupModel() {
  const select = $('modelPlant'), day = $('modelDay'), canvas = $('modelCanvas'), tree = $('modelTree'), counts = $('modelCounts');
  const showDay = bindRange(day, (v) => `day ${v}`);
  let base, frame;
  const draw = () => {
    const plant = grownCopy(base, Number(day.value));
    drawPlant(canvas, plant, frame);
    const tally = {};
    const rows = [];
    const LIMIT = 90;
    let hidden = 0;
    const line = (depth, part) => {
      const kind = CLASS_OF(part);
      tally[kind] = (tally[kind] ?? 0) + 1;
      if (rows.length >= LIMIT) { hidden++; return; }
      rows.push([depth, kind, describe(part)]);
    };
    // A stem is a chain: each internode, what hangs off it (indented), then the next one up.
    const stem = (start, depth) => {
      for (let part = start; part; ) {
        if (!(part instanceof Internode)) { slot(part, depth); return; }
        line(depth, part);
        if (part.leftLeaf) line(depth + 1, part.leftLeaf);
        if (part.rightLeaf) line(depth + 1, part.rightLeaf);
        slot(part.leftBranchPlantPart, depth + 1);
        slot(part.rightBranchPlantPart, depth + 1);
        part = part.nextPlantPart;
      }
    };
    const slot = (part, depth) => {
      if (!part) return;
      if (part instanceof Internode) stem(part, depth);
      else {
        line(depth, part);
        if (part instanceof Inflorescence) for (const flower of part.flowers) line(depth + 1, flower);
      }
    };
    stem(plant.firstPhytomer, 0);
    tree.replaceChildren(...rows.flatMap(([depth, kind, text]) => {
      const span = document.createElement('span');
      span.className = `k-${kind}`;
      span.textContent = text;
      return ['  '.repeat(depth), span, '\n'];
    }));
    if (hidden) {
      const more = document.createElement('span');
      more.className = 'more';
      more.textContent = `… and ${hidden} more parts`;
      tree.append(more);
    }
    if (!rows.length) tree.textContent = 'Nothing yet: on day 0 the plant is only a seed.';
    counts.replaceChildren(...Object.entries(tally).map(([kind, n]) => {
      const li = document.createElement('li');
      const plural = { leaf: 'leaves', fruit: 'fruit', inflorescence: 'inflorescences' }[kind] ?? `${kind}s`;
      li.textContent = `${n} ${n === 1 ? kind : plural}`;
      return li;
    }));
  };
  const choose = () => {
    base = plantByKey(select.value);
    day.max = base.pGeneral.ageAtMaturity;
    day.value = base.pGeneral.ageAtMaturity;
    showDay();
    frame = frameFor(base, canvas);
    draw();
  };
  day.addEventListener('input', draw);
  select.addEventListener('change', choose);
  choose();
}

// ------------------------------------------------------------------ 2. placement

function setupPlacement() {
  const select = $('placePlant'), canvas = $('placeCanvas'), state = $('placeState');
  const [x, y, scale, rx, ry, rz] = ['placeX', 'placeY', 'placeScale', 'placeRX', 'placeRY', 'placeRZ'].map($);
  let plant, fitted;
  const shows = [bindRange(x, (v) => `${v} mm`), bindRange(y, (v) => `${v} mm`), bindRange(rx, (v) => `${v}°`), bindRange(ry, (v) => `${v}°`), bindRange(rz, (v) => `${v}°`)];
  const scaleOut = scale.parentElement.querySelector('output');
  const draw = () => {
    plant.basePoint_mm = { x: Number(x.value), y: Number(y.value) };
    plant.drawingScale_PixelsPerMm = (fitted * Number(scale.value)) / 100;
    plant.xRotation = Number(rx.value); plant.yRotation = Number(ry.value); plant.zRotation = Number(rz.value);
    scaleOut.textContent = `${fmt(plant.drawingScale_PixelsPerMm, 2)} px/mm`;
    // The page here is 1 pixel per millimetre, so the base point is also the pixel.
    drawPlant(canvas, plant, { scale: plant.drawingScale_PixelsPerMm, x: plant.basePoint_mm.x, y: plant.basePoint_mm.y });
    const context = canvas.getContext('2d');
    context.strokeStyle = '#c00000';
    context.lineWidth = 1;
    context.beginPath();
    context.moveTo(plant.basePoint_mm.x - 8, plant.basePoint_mm.y + 0.5); context.lineTo(plant.basePoint_mm.x + 8, plant.basePoint_mm.y + 0.5);
    context.moveTo(plant.basePoint_mm.x + 0.5, plant.basePoint_mm.y - 8); context.lineTo(plant.basePoint_mm.x + 0.5, plant.basePoint_mm.y + 8);
    context.stroke();
    state.textContent = plantToText(plant).split('\r\n').filter((line) => /\[kState/.test(line)).join('\n');
  };
  const choose = () => {
    plant = grownCopy(plantByKey(select.value));
    // Fit the plant to most of the page's height, standing on its base point.
    const b = plant.measure(1, 0, 0);
    fitted = Math.min((canvas.height * 0.85) / Math.max(1, b.bottom - b.top), (canvas.width * 0.8) / Math.max(1, b.right - b.left));
    x.value = Math.round(canvas.width / 2 - ((b.left + b.right) / 2) * fitted);
    y.value = Math.round(canvas.height - 12 - b.bottom * fitted);
    scale.value = 100; rx.value = 0; ry.value = 0; rz.value = 0;
    shows.forEach((s) => s());
    draw();
  };
  for (const input of [x, y, scale, rx, ry, rz]) input.addEventListener('input', draw);
  select.addEventListener('change', choose);
  choose();
}

// ------------------------------------------------------------------ 3. camera

function setupCamera() {
  const axes = $('camAxes'), plantCanvas = $('camPlant'), select = $('camPlantSel'), matrixOut = $('camMatrix');
  const [step, cx, cy, cz] = ['camStep', 'camX', 'camY', 'camZ'].map($);
  [cx, cy, cz].forEach((input) => bindRange(input, (v) => `${v}° (${Math.round((v * 256) / 360)} steps)`));
  const STEPS = ['reset: level, at the base point', 'rotateZ(64): a quarter turn, heading up', 'rotateX(x rotation)', 'rotateY(y rotation)', 'rotateZ(z rotation)'];
  let base;
  const turtle = new Turtle(new RasterSurface(new Raster(2, 2)));
  const draw = () => {
    const n = Number(step.value);
    $('camStepOut').textContent = `${n}: ${STEPS[n]}`;
    turtle.reset(DRAW_MODES.solids, 1, 0, 0);
    const turns = [() => turtle.rotateZ(64), () => turtle.rotateX((Number(cx.value) * 256) / 360), () => turtle.rotateY((Number(cy.value) * 256) / 360), () => turtle.rotateZ((Number(cz.value) * 256) / 360)];
    for (let i = 0; i < n; i++) turns[i]();
    const m = turtle.matrix;
    // transform(x, y, z) sends the turtle's own x axis to (a0, b0, c0), and so on.
    const columns = [['x: heading', '#c00000', m.a0, m.b0, m.c0], ['y', '#008000', m.a1, m.b1, m.c1], ['z', '#0000c0', m.a2, m.b2, m.c2]];
    const context = axes.getContext('2d');
    const W = axes.width, H = axes.height, c = { x: W / 2, y: H / 2 }, R = 110;
    context.fillStyle = '#fff'; context.fillRect(0, 0, W, H);
    context.strokeStyle = '#ddd'; context.lineWidth = 1;
    context.beginPath(); context.moveTo(0, c.y + 0.5); context.lineTo(W, c.y + 0.5); context.moveTo(c.x + 0.5, 0); context.lineTo(c.x + 0.5, H); context.stroke();
    context.fillStyle = '#888'; context.font = '11px "ABC Areal", sans-serif';
    context.fillText('screen x →', W - 64, c.y - 4); context.fillText('↓ screen y', c.x + 4, H - 6);
    // Draw the axis pointing away first, so the nearest is on top.
    const labelRow = new Map(columns.map((column, i) => [column[0], i]));
    for (const [label, color, ax, ay, az] of columns.slice().sort((p, q) => p[4] - q[4])) {
      const ex = c.x + ax * R, ey = c.y + ay * R;
      context.strokeStyle = color; context.fillStyle = color;
      context.globalAlpha = az < -0.05 ? 0.45 : 1;
      context.lineWidth = 3;
      context.beginPath(); context.moveTo(c.x, c.y); context.lineTo(ex, ey); context.stroke();
      context.beginPath(); context.arc(ex, ey, 4 + Math.max(0, az) * 3, 0, Math.PI * 2); context.fill();
      context.font = 'bold 12px "ABC Areal", sans-serif';
      // Labels stacked by axis, since two arrows can land on the same spot.
      context.fillText(`${label} ${az > 0.05 ? '(toward you)' : az < -0.05 ? '(away)' : ''}`, ex + 6, ey - 6 - labelRow.get(label) * 14);
      context.globalAlpha = 1;
    }
    const row = (a, b, c2) => [a, b, c2].map((v) => (v >= 0 ? ' ' : '') + v.toFixed(3)).join('  ');
    matrixOut.textContent = `matrix (columns = where the turtle's x, y, z axes point on screen)\n${row(m.a0, m.a1, m.a2)}\n${row(m.b0, m.b1, m.b2)}\n${row(m.c0, m.c1, m.c2)}`;
    const plant = grownCopy(base);
    plant.xRotation = Number(cx.value); plant.yRotation = Number(cy.value); plant.zRotation = Number(cz.value);
    drawPlant(plantCanvas, plant, frameFor(base, plantCanvas, 0.8));
  };
  const choose = () => { base = plantByKey(select.value); draw(); };
  for (const input of [step, cx, cy, cz]) input.addEventListener('input', draw);
  select.addEventListener('change', choose);
  choose();
}

// ------------------------------------------------------------------ 4. the walk

function setupWalk() {
  const select = $('walkPlant'), canvas = $('walkCanvas'), slider = $('walkStep'), readout = $('walkReadout'), chart = $('walkDepth');
  let walk = [], options, timer = null;
  const point = (p) => `(${fmt(p[0])}, ${fmt(p[1])}, ${fmt(p[2])})`;
  const drawChart = (k) => {
    const n = Math.max(1, walk.length), maxDepth = Math.max(2, ...walk.map((item) => item.depth));
    const W = 600, H = 90;
    const xs = (i) => (i / n) * W, ys = (d) => H - 6 - ((d - 1) / (maxDepth - 1)) * (H - 16);
    const step = Math.max(1, Math.floor(walk.length / 1200));
    const points = walk.filter((_, i) => i % step === 0).map((item, j) => `${xs(j * step).toFixed(1)},${ys(item.depth).toFixed(1)}`).join(' ');
    const ns = 'http://www.w3.org/2000/svg';
    const make = (tag, attrs, text) => { const node = document.createElementNS(ns, tag); for (const [a, v] of Object.entries(attrs)) node.setAttribute(a, v); if (text) node.textContent = text; return node; };
    chart.replaceChildren(
      make('polyline', { class: 'depth', points }),
      make('line', { class: 'now', x1: xs(k), x2: xs(k), y1: 0, y2: H }),
      make('text', { x: 4, y: 12 }, `stack depth (max ${maxDepth})`),
    );
  };
  const draw = () => {
    const k = Number(slider.value);
    $('walkStepOut').textContent = `${k} / ${walk.length}`;
    const current = walk[k - 1];
    paintList(canvas, walk, options, {
      count: k,
      after: (raster) => {
        if (!current) return;
        const p = current.points.map(([x, y]) => [Math.round(x), Math.round(y)]);
        for (let i = 0; i < p.length; i++) {
          if (p.length === 2 && i === 1) break;
          const a = p[i], b = p[(i + 1) % p.length];
          raster.line(a[0], a[1], b[0], b[1], RED, 2);
        }
        const tip = p[p.length - 1];
        raster.line(tip[0], tip[1], tip[0], tip[1], RED, 6); // the turtle, more or less
      },
    });
    readout.textContent = current
      ? `${current.isLine ? 'Line' : 'Triangle'} from a ${current.kind}, stack depth ${current.depth}. Points (x, y, z): ${current.points.map(point).join(' → ')}`
      : 'Nothing drawn yet. Press Play or drag the slider.';
    drawChart(k);
  };
  const stop = () => { clearInterval(timer); timer = null; $('walkPlay').textContent = 'Play'; };
  const choose = () => {
    stop();
    const plant = plantByKey(select.value);
    ({ walk, options } = record(plant, frameFor(plant, canvas), 'solids'));
    slider.max = walk.length;
    slider.value = Math.min(walk.length, 0);
    draw();
  };
  $('walkPlay').addEventListener('click', () => {
    if (timer) { stop(); return; }
    if (Number(slider.value) >= walk.length) slider.value = 0;
    $('walkPlay').textContent = 'Stop';
    const per = Math.max(1, Math.ceil(walk.length / 300));
    timer = setInterval(() => {
      slider.value = Math.min(walk.length, Number(slider.value) + per);
      draw();
      if (Number(slider.value) >= walk.length) stop();
    }, 1000 / 30);
  });
  slider.addEventListener('input', () => { stop(); draw(); });
  select.addEventListener('change', choose);
  choose();
}

// ------------------------------------------------------------------ 5. projection

function setupProjection() {
  const select = $('orthoPlant'), front = $('orthoFront'), side = $('orthoSide'), spin = $('orthoSpin'), readout = $('orthoReadout');
  bindRange(spin, (v) => `${v}°`);
  let base, frame;
  const draw = () => {
    const plant = grownCopy(base);
    plant.xRotation = Number(spin.value);
    drawPlant(front, plant, frame);
    // The same shapes, x swapped for z: seen from the right-hand side.
    const { walk, options } = record(plant, frame, 'solids');
    const zs = walk.flatMap((item) => item.points.map((p) => p[2]));
    const zMin = Math.min(...zs), zMax = Math.max(...zs);
    const centre = (zMin + zMax) / 2;
    const turned = walk.map((item) => {
      const points = item.points.map(([x, y, z]) => [side.width / 2 + (z - centre), y, -x]);
      const out = { ...item, points, zForSorting: Math.min(...points.map((p) => p[2])) };
      if (!item.isLine) {
        const [a, b, c] = points;
        out.backFacing = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]) < 0;
      }
      return out;
    });
    paintList(side, sorted(turned), options);
    const xs = walk.flatMap((item) => item.points.map((p) => p[0]));
    readout.textContent = `${walk.length} shapes. The plant is ${fmt(Math.max(...xs) - Math.min(...xs), 0)} px wide on screen and ${fmt(zMax - zMin, 0)} px deep; the front view keeps none of the depth except the order things are painted in.`;
  };
  const choose = () => { base = plantByKey(select.value); frame = frameFor(base, front, 0.8); draw(); };
  spin.addEventListener('input', draw);
  select.addEventListener('change', choose);
  choose();
}

// ------------------------------------------------------------------ 6. sorting

function setupSorting() {
  const select = $('sortPlant'), back = $('sortBack'), readout = $('sortReadout');
  const canvases = [$('sortWalk'), $('sortTri'), $('sortTdo')];
  let walk, options;
  const draw = () => {
    const recolor = back.checked ? (item) => (item.isLine || !item.backFacing ? item : { ...item, backColor: MAGENTA }) : null;
    const pictures = [walk, sorted(keyed(walk, false)), sorted(keyed(walk, true))]
      .map((list, i) => paintList(canvases[i], list, options, { recolor }).pixels.slice());
    const differ = (x, y) => x.reduce((n, v, i) => n + (v !== y[i]), 0);
    const triangles = walk.filter((item) => !item.isLine);
    readout.textContent = `${walk.length - triangles.length} lines and ${triangles.length} triangles, ${triangles.filter((t) => t.backFacing).length} of them showing their back face. `
      + `Compared with the original's picture, walk order changes ${differ(pictures[0], pictures[2]).toLocaleString()} pixels and sorting triangle by triangle changes ${differ(pictures[1], pictures[2]).toLocaleString()}.`;
  };
  const choose = () => {
    const plant = plantByKey(select.value);
    ({ walk, options } = record(plant, frameFor(plant, canvases[0]), 'solids'));
    draw();
  };
  back.addEventListener('change', draw);
  select.addEventListener('change', choose);
  choose();
}

// ------------------------------------------------------------------ 7. rasterizing

function setupPixels() {
  const canvas = $('pixCanvas'), width = $('pixWidth'), smooth = $('pixSmooth'), readout = $('pixReadout');
  bindRange(width, (v) => `${v} px`);
  const W = 48, H = 32, K = canvas.width / W;
  const raster = new Raster(W, H);
  let tri, line;
  const random = () => {
    const r = (a, b) => a + Math.random() * (b - a);
    tri = [[r(2, 20), r(2, 14)], [r(26, 46), r(4, 16)], [r(8, 30), r(18, 30)]];
    line = [[r(2, 16), r(20, 30)], [r(30, 46), r(2, 12)]];
  };
  const draw = () => {
    raster.clear(WHITE);
    raster.smooth = smooth.checked;
    const t = tri.map(([x, y]) => [Math.round(x), Math.round(y)]);
    raster.fillTriangle(t[0][0], t[0][1], t[1][0], t[1][1], t[2][0], t[2][1], rgb(120, 190, 120));
    const l = smooth.checked ? line : line.map(([x, y]) => [Math.round(x), Math.round(y)]);
    raster.line(l[0][0], l[0][1], l[1][0], l[1][1], rgb(40, 60, 160), Number(width.value));
    const context = canvas.getContext('2d');
    const bytes = new Uint8Array(raster.pixels.buffer);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4;
        context.fillStyle = `rgb(${bytes[i]},${bytes[i + 1]},${bytes[i + 2]})`;
        context.fillRect(x * K, y * K, K, K);
      }
    }
    context.strokeStyle = 'rgba(0,0,0,0.12)'; context.lineWidth = 1;
    context.beginPath();
    for (let x = 0; x <= W; x++) { context.moveTo(x * K + 0.5, 0); context.lineTo(x * K + 0.5, H * K); }
    for (let y = 0; y <= H; y++) { context.moveTo(0, y * K + 0.5); context.lineTo(W * K, y * K + 0.5); }
    context.stroke();
    // The exact shapes, through pixel centres.
    const at = ([x, y]) => [x * K + K / 2, y * K + K / 2];
    context.strokeStyle = '#d00000'; context.lineWidth = 1.5;
    context.beginPath();
    context.moveTo(...at(t[0])); context.lineTo(...at(t[1])); context.lineTo(...at(t[2])); context.closePath();
    context.moveTo(...at(l[0])); context.lineTo(...at(l[1]));
    context.stroke();
    const rows = Math.max(...t.map((p) => p[1])) - Math.min(...t.map((p) => p[1])) + 1;
    readout.textContent = `The triangle is ${rows} spans, one per row. The line ${smooth.checked ? 'is antialiased: each pixel is mixed toward the colour by how much the stroke covers it' : `is Bresenham: ${Math.max(Math.abs(l[1][0] - l[0][0]), Math.abs(l[1][1] - l[0][1])) + 1} steps, one pixel (or one disc) per step`}.`;
  };
  $('pixNew').addEventListener('click', () => { random(); draw(); });
  width.addEventListener('input', draw);
  smooth.addEventListener('change', draw);
  random();
  draw();
}

function setupPicking() {
  const select = $('pickPlantSel'), colours = $('pickPlant'), partsCanvas = $('pickParts'), readout = $('pickReadout');
  let plant, raster;
  const hue = (id) => (id * 137.508) % 360;
  const draw = () => {
    raster = drawPlant(colours, plant, frameFor(plant, colours));
    const context = partsCanvas.getContext('2d');
    const image = context.createImageData(raster.width, raster.height);
    const cache = new Map();
    for (let i = 0; i < raster.parts.length; i++) {
      const id = raster.parts[i];
      let rgbValue = [255, 255, 255];
      if (raster.owners[i]) {
        if (!cache.has(id)) {
          const h = hue(id) / 60, x = 1 - Math.abs((h % 2) - 1);
          const [r, g, b] = h < 1 ? [1, x, 0] : h < 2 ? [x, 1, 0] : h < 3 ? [0, 1, x] : h < 4 ? [0, x, 1] : h < 5 ? [x, 0, 1] : [1, 0, x];
          cache.set(id, [r, g, b].map((v) => Math.round(70 + v * 170)));
        }
        rgbValue = cache.get(id);
      }
      image.data.set([...rgbValue, 255], i * 4);
    }
    context.putImageData(image, 0, 0);
  };
  const point = (event) => {
    const box = event.currentTarget.getBoundingClientRect();
    const x = Math.floor(((event.clientX - box.left) / box.width) * raster.width);
    const y = Math.floor(((event.clientY - box.top) / box.height) * raster.height);
    const i = y * raster.width + x;
    if (!raster.owners[i]) { readout.textContent = `Pixel (${x}, ${y}): background.`; return; }
    const id = raster.parts[i];
    const part = plant.plantPartForPartID(id);
    readout.textContent = `Pixel (${x}, ${y}): part #${id}, ${part ? describe(part) : 'a part with no ID (a 3D object drawn as a box)'}.`;
  };
  for (const canvas of [colours, partsCanvas]) canvas.addEventListener('mousemove', point);
  const choose = () => { plant = grownCopy(plantByKey(select.value)); draw(); };
  select.addEventListener('change', choose);
  choose();
}

// ------------------------------------------------------------------ 8. several plants

function setupSeveral() {
  const a = $('multiA'), b = $('multiB'), shift = $('multiShift'), depth = $('multiDepth'), canvas = $('multiCanvas'), readout = $('multiReadout');
  bindRange(shift, (v) => `${v} px`);
  bindRange(depth, (v) => `${v > 0 ? '+' : ''}${v} px`);
  let swapped = false;
  const mode = () => document.querySelector('input[name="multiMode"]:checked').value;
  const draw = () => {
    const first = grownCopy(plantByKey(a.value)), second = grownCopy(plantByKey(b.value));
    // One scale for both, so their sizes compare; both stand on the same ground line.
    const scaleFor = (p) => { const m = p.measure(1, 0, 0); return { m, s: (canvas.height * 0.85) / Math.max(1, m.bottom - m.top) }; };
    const fa = scaleFor(first), fb = scaleFor(second);
    const scale = Math.min(fa.s, fb.s, (canvas.width * 0.5) / Math.max(1, fa.m.right - fa.m.left, fb.m.right - fb.m.left));
    const ground = canvas.height - 10;
    const place = (p, f, dx) => ({ plant: p, frame: { scale, x: canvas.width / 2 + dx - ((f.m.left + f.m.right) / 2) * scale, y: ground - f.m.bottom * scale } });
    let list = [place(first, fa, -20), place(second, fb, -20 + Number(shift.value))];
    const offsets = [0, Number(depth.value)];
    if (swapped) { list = list.reverse(); offsets.reverse(); }
    depth.disabled = mode() !== 'merged';
    if (mode() === 'separate') {
      const { raster, turtle } = painterFor(canvas);
      raster.clear(WHITE);
      POSING.drawingForOutput = true;
      try {
        for (const { plant, frame } of list) plant.drawOn(turtle, DRAW_MODES.solids, frame.scale, frame.x, frame.y);
      } finally { POSING.drawingForOutput = false; }
      show(canvas, raster);
      readout.textContent = `${list[1].plant.name} is drawn second, so it covers ${list[0].plant.name} wherever they overlap. Swap the order to see the other way round.`;
    } else {
      // Record each plant, key its shapes the way finish() would, then sort them all at once.
      const shapes = list.flatMap(({ plant, frame }, i) => keyed(record(plant, frame).walk, true, offsets[i]));
      paintList(canvas, sorted(shapes), DRAW_MODES.solids);
      readout.textContent = `${shapes.length} shapes from both plants, sorted together. Leaves of one can now sit in front of the other's and behind it at the same time. Move the second plant's depth to push it back or bring it forward.`;
    }
  };
  for (const input of [a, b]) input.addEventListener('change', draw);
  for (const input of [shift, depth]) input.addEventListener('input', draw);
  for (const radio of document.querySelectorAll('input[name="multiMode"]')) radio.addEventListener('change', draw);
  $('multiSwap').addEventListener('click', () => { swapped = !swapped; draw(); });
  draw();
}

// ------------------------------------------------------------------ 9. export

function setupExport() {
  const select = $('objPlant'), text = $('objText'), readout = $('objReadout');
  let out, name;
  const draw = () => {
    const plant = grownCopy(plantByKey(select.value));
    name = plant.name.replace(/[^\w.-]+/g, '-');
    out = exportPlantsToObj([plant], `${name}.mtl`);
    const lines = out.obj.split('\n');
    const count = (prefix) => lines.filter((line) => line.startsWith(prefix)).length;
    text.textContent = lines.slice(0, 40).join('\n') + (lines.length > 40 ? `\n… ${lines.length - 40} more lines` : '');
    readout.textContent = `${count('v ')} vertices, ${count('f ')} faces, ${count('usemtl ')} material changes. Coordinates are millimetres from the plant's base.`;
  };
  $('objDownload').addEventListener('click', () => {
    for (const [ext, body] of [['obj', out.obj], ['mtl', out.mtl]]) {
      const link = document.createElement('a');
      link.href = URL.createObjectURL(new Blob([body], { type: 'text/plain' }));
      link.download = `${name}.${ext}`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    }
  });
  select.addEventListener('change', draw);
  draw();
}

// ------------------------------------------------------------------ start

tagKinds();
await loadPlants();
const DEFAULTS = {
  modelPlant: 'tomato', placePlant: 'sunflower', camPlantSel: 'sunflower', walkPlant: 'phlox', orthoPlant: 'sunflower',
  sortPlant: 'bush-like plant', pickPlantSel: 'tomato', multiA: 'coreopsis', multiB: 'bush-like plant', objPlant: 'red tulip',
};
for (const [id, name] of Object.entries(DEFAULTS)) fillPlantSelect($(id), name);
fillExcerpts();
for (const setup of [setupModel, setupPlacement, setupCamera, setupWalk, setupProjection, setupSorting, setupPixels, setupPicking, setupSeveral, setupExport]) {
  try {
    setup();
  } catch (error) {
    console.error(setup.name, error);
  }
}
