# PlantStudio for the web

A browser port of PlantStudio Botanical Illustration Software 2.10 (2002), by Cynthia F. Kurtz
and Paul D. Fernhout. Plants grow from the original simulation and draw with hard-edged
Win98-style pixels, in an interface built with [98.css](https://jdan.github.io/98.css/).

**Try it at [amadansari.net/plantstudio](https://amadansari.net/plantstudio/plantstudio-main.html).** To run your own copy:

```sh
python3 -m http.server 8123 --bind 127.0.0.1   # then open http://127.0.0.1:8123/plantstudio-main.html
```

It's static files with no build step. It has to be served over HTTP because ES modules don't
load from `file://`.

## How it was made

The starting point was `kfps210.exe`, and the plan was to decompile it. That turned out not to
be needed.

### 1. Identify the file, without running it

`file` says it's a PE32 executable, but the `MZP` header and strings like `TObject` show a
Delphi stub, and "The setup files are corrupted" shows it's an installer. The real program is
inside it. The marker `i108g32` and `rDlPtS` make it a very old Inno Setup, too old for
`innoextract`, which reports "Not a supported Inno Setup installer!".

### 2. Unpack it by hand

Inno stores its files as zlib streams with a `zlb\x1a` header, so a short Python script finds
each marker and inflates what follows. All 23 chunks came out intact: three executables, the
license, the readme, the help contents, 13 `.pla` plant files and a parameter hints page.

### 3. Look for the source before decompiling

The readme names the program, and the authors later published the source at
[github.com/pdfernhout/PlantStudio](https://github.com/pdfernhout/PlantStudio) under GPL v3 or
later. This matters twice. The 2002 license in the installer forbids reverse engineering and
derivative works, and Delphi decompilers recover forms and class names but not method bodies.
The published source has neither problem, so nothing here was decompiled.

Always check for this first. Old freeware is often better preserved than it looks.

### 4. Pick the source of truth

The repo has the Delphi source and the authors' automatic translations to Python and Java.
The Python is much easier to read, but it isn't the same program: Delphi's `round` is banker's
rounding, `/` between integers means something else in Python 2, and `div` got lost in
translation. So the Pascal decided every question, and the Python served as a map.

### 5. Port the engine

| Original | Here | Job |
|---|---|---|
| `urandom`, `umath`, `usupport`, `utravers` | `src/model/support.js` | RNG, S-curves, colors |
| `u3dsupport`, `uturtle` | `src/model/turtle.js` | 3D turtle with 256-step angles |
| `utdo` | `src/model/tdo.js` | Triangle meshes for leaves and petals |
| `upart`, `uintern`, `uleaf`, `umerist`, `uinflor`, `ufruit` | `src/model/parts.js` | The growing plant |
| `uplant`, `ubreedr` | `src/model/plant.js` | Daily growth, `.pla` files, breeding |
| `udrawingsurface` | `src/model/surface.js` | Polygon sorting and drawing |
| `Parameters.tab` | `src/model/params.js` (generated) | All 352 parameters |

Plants are grown from a stored random seed, so **the order of every random call is part of the
file format**. Change one and a saved plant grows into a different shape. Some oddities in the
original are kept on purpose, with a comment at each one, because the shipped plants were
tuned against them: flowers age twice a day, biomass reductions never run, and a "no bud"
flower leaves the turtle stack one level deep.

Windows GDI is replaced by a small software rasterizer. A browser canvas would antialias
everything, and those hard edges are much of the look.

### 6. Check it against something other than your eyes

A typo in the port doesn't crash. It just grows a slightly different plant. So `test/reference/`
runs the authors' Python on Python 3, patched to Pascal's semantics, and `test/` compares every
line and triangle with this port at three ages for each of the 60 bundled plants.

The first run matched 14 of 131 drawings. Pascal re-reads a branch slot after visiting it,
because a bud can replace itself with a new stem mid-walk, and the port had kept the old
reference. After that one fix, **131 of 131 drawings match across 371,257 primitives**.

### 7. Rebuild the interface

`Umain.lfm` and `ubreedr.lfm` give the original window's menus, tabs and controls, and the
toolbar bitmaps are the originals. 98.css has no menu bar, so `style.css` adds one.
Everything is ordinary HTML, so it also works on a phone.

## What's in, and what's not

Ported: the 7 plant libraries, all parameters and sections, the life cycle graph and animation,
the Breeder, Time Series, the Plant Wizard, posing, the 3D Object Editor, arranging and aligning
plants, the drag, scroll, rotate, magnify and pose tools, boxes, wire frames and solids, stats,
notes, opening and saving `.pla` files, PNG and OBJ export, and printing.

Not ported:

- Undo in the main window. The 3D Object Editor has its own undo.
- The other 3D export formats (DXF, 3DS, LWO, VRML, POV), and reading or writing DXF in the editor.
- The Plant Mover, 3D Object Mover, Painter nozzles and animation files.

The six tutorial files aren't included because they exist only in the 2002 installer, which is
not GPL. The seven libraries come from the GPL repo.

Deliberate differences from the original:

- OBJ files are in millimeters. The original mixed millimeters for position with zoomed pixels
  for size, so an arrangement's export depended on the window's zoom.
- OBJ materials are named by color rather than by plant part, and a selection or all visible
  plants are exported with fixed settings instead of through the export options dialog.
- Clicking a plant part picks what's visibly on top, from a per-pixel buffer. The original
  tested polygons in sorted order.
- Wizard answers last until the page reloads. The original saved them in its settings file.

Limits on accuracy:

- The growth and drawing engine is checked against the patched Python, not the original Windows
  program.
- Delphi evaluates some math in 80-bit floats and stores 32-bit ones, where JavaScript uses
  64-bit throughout, so an angle right on a rounding boundary could occasionally differ by one
  step from the Windows version.
- The reference comparison also covers posing: 262 of 262 drawings match with generated poses,
  in both output and on-screen modes. Its picking, tab and file handling have behavior tests.
- OBJ export, the wizard and the breeder are ported from the Pascal and have behavior tests,
  but no reference run behind them, and OBJ files haven't been opened in a 3D program.

## Explainers

`how-plants-grow.html` walks through growth, and `rendering.html` follows one picture from the
plant's part tree to pixels: placement, the turtle as camera, the walk, the (absent)
projection, depth sorting, rasterizing and picking, several plants, and OBJ export. Both draw
every example live with the engine and read their code excerpts from `src/`.

## Plant lab

`plant-lab.html` is a page for learning the engine by changing it. Keep it open beside your
editor:

```sh
node tools/plant-lab.mjs      # serves the repo at http://127.0.0.1:8124/plant-lab.html and opens it
```

- **Knobs** for size, colours, growth, age, nodes, angles and drawing. They change a plant's
  parameters in the browser until you save it as one of your plants, and never touch the
  `.pla` files.
- **A reference sheet** for each topic: what happens, each parameter's "code" button (every line
  that reads it), the main functions (they open in your editor), and edits to try.
- **Live reload.** Save any file under `src/` and the drawing is redone with your code.
  The engine runs in a Web Worker, so a mistake can't take the page down. Syntax errors show
  their file and line (from `node --check`), runtime errors show the line that threw, and an
  endless loop is stopped after a timeout. The last working picture stays up meanwhile.
- **Turn and zoom the picture.** Drag to turn the plant, shift- or right-drag to move it, and
  scroll or pinch to zoom toward the cursor. The arrow keys, + and − also work, and
  double-click or 0 resets the view.
- **Paint, Spin and PNG.** ▶ Paint replays the picture one shape at a time, in the engine's
  order or the turtle's walk order, outlining each new shape. Spin turns the plant around its
  stem, also while it grows. Show limits the picture to lines (stems) or triangles (3D objects).
  PNG and Copy take the canvas's exact pixels, optionally scaled up by whole pixels.
  ▶ Grow, ▶ Paint and Spin pause and carry on (❚❚ / ▶). A paint paused part-way stays painted
  that far while you turn, spin or grow the plant; ■ shows it whole again.
  **● Rec** records a session as one video, at 60 fps: armed, it starts with the next Grow,
  Paint or Spin, every one after adds to it, and pausing cuts, so you can build scenes (paint,
  pause, spin, pause, paint more…). **■ Finish** ends it. The page sends each frame to the lab
  server, which pipes it into ffmpeg with the same formats as `tools/render-video.mjs`
  (ProRes 4444, lossless or shareable H.264, or PNG frames), into `videos/`.
- **Parts drawn** hides parts of the plant by their .pla names (petioles, bracts, sepals,
  anthers, fruit…) without moving the rest, and **Smooth lines** swaps Bresenham's hard-pixel
  lines for antialiased ones.
- **Your plants** are plant files (`<name>.json`, in `plants/` unless you save them elsewhere).
  A plant file is the whole plant (every parameter, 3D objects and fade colours included, and
  the PlantStudio plant it started from) plus how the lab shows it: angle, zoom, pan, size,
  fit, draw mode, background, gradient, parts drawn, age, overgrowth and output settings.
  **Open…** (beside the plant list) and **Save as…** use the macOS file dialogs. With a plant
  file open, **Save** (or ⌘S) writes back to it; with a PlantStudio plant open, ⌘S is Save as….
  The PlantStudio plants in `data/` are only starting points; the lab never writes them. Edits
  stay in the browser until you save, and **● unsaved** by the plant's name says so. The
  Changes tab always compares with the original PlantStudio plant, and each plant keeps its
  own view. `plant-lab.html#open=/path/to/plant.json` opens a file directly.
- **Finder icons.** Saving gives the file a picture of the plant, as shown, for its icon.
  macOS keeps custom icons outside the file's contents, so git and some copies drop them:
  plants in `plants/` also keep the picture in `plants/thumbnails/`, and the lab server puts
  missing icons back when it starts. Opening a file that has no icon gives it one.
- **Arrangements** (`arrange.html`, or **Arrange ↗** in the lab) put several plant files in one
  picture. Plants are linked, not copied: an arrangement file (in `arrangements/` to start
  with) keeps each plant's path, relative and absolute, and when you save a plant in the lab
  every open arrangement using it redraws. Here you only place plants: across, lift and depth
  on a stage, size and turn. The camera is saved with the arrangement: **Flat** (straight on;
  depth only decides what's in front) or **Perspective** (further back is higher and smaller),
  and an orbit angle, with Spin. Each plant is drawn and sorted by the original code, so a
  one-plant arrangement is pixel for pixel the lab's picture. In Solids the plants' sorted
  shapes are then merged by depth, so overlapping plants weave together; Wire frames and
  Boxes don't sort, so plants paint whole, back to front, like PlantStudio's own window.
  **▶ Paint** lays an arrangement down shape by shape, plants in a draw order you set
  (▲ ▼ in Painting), one after another, together, staggered or from custom starts. Each plant
  paints with the Paint seconds and order saved in its file, paced like the lab (at least a
  shape a frame), or all with the same. Like the lab, a frame only adds new shapes: each
  plant paints into its own layer and the layers stack back to front, so a plant painted
  later grows in behind one in front of it. In Wire frames and Boxes the last frame is the
  picture; in Solids, where overlapping plants weave together, the weave appears at the end.

## Videos

`tools/render-video.mjs` grows a plant with the engine, overgrowth included, and pipes each
day's pixels into ffmpeg, so the video has the pixels the page draws. It makes ProRes 4444 by
default, which every Mac player and editor reads correctly; `--format lossless` is bit-exact
RGB H.264, which only VLC, mpv and IINA read correctly. It needs Node and ffmpeg.

```sh
node tools/render-video.mjs --list                       # your plants and the bundled ones
node tools/render-video.mjs phlox --size 3840x2160      # 4K ProRes 4444, +150 days at 3% a day
node tools/render-video.mjs "Pink daisy big"            # one of your plants (plants/*.json), with its
                                                         # saved draw mode, background and frame rate
node tools/render-video.mjs thistle --mode swell --draw boxes --bg '#ffe8f0' --format lossless
node tools/render-video.mjs --help                       # every option
```

## Tests

```sh
node test/smoke.mjs        # every plant grows and draws
node test/roundtrip.mjs    # saving and copying change nothing
node test/features.mjs     # posing, OBJ export, wizard logic, 3D object edits
node test/browser-check.mjs http://127.0.0.1:8123/plantstudio-main.html /tmp/shots      # the main window in real Chrome
node test/browser-features.mjs http://127.0.0.1:8123/plantstudio-main.html /tmp/shots   # the feature windows in real Chrome
```

The browser tests import Playwright from a local path; change that line to match your machine.
To repeat the reference comparison, see the steps at the top of `test/reference/run.py`. It
runs third-party code from the upstream repo, so read it first.

## License

GPL v3 or later, as required by the original source; see `COPYING` and `LICENSE-upstream.txt`.
The source is copyright 1993-2011 Cynthia F. Kurtz and Paul D. Fernhout. "PlantStudio" is their
trademark, which they permit for derivatives that are open and properly attributed.
98.css is MIT licensed; see `vendor/98.css/LICENSE`.
