# PlantStudio web: working notes

A browser port of PlantStudio 2.10, the 2002 botanical illustration program. It is a
static site with no build step, no bundler and no npm dependencies. ES modules must be
served over HTTP, not opened from `file://`. `package.json` only sets `"type": "module"`
and the license.

Read `README.md` first: it explains the port, what is and isn't implemented, and the
deliberate differences from the original. The rest of this file is the practical workflow.

## Layout

- `plantstudio-main.html`, `style.css`, `src/ui/` — the main PlantStudio app.
- `src/model/` — the growth, turtle, mesh, sorting and raster engine. This is the core.
  - `plant.js` (daily growth, `.pla` reading/writing), `parts.js` (stems, leaves, buds,
    flowers), `turtle.js` (3D turtle/camera), `tdo.js` (triangle meshes), `surface.js`
    (polygon sorting, software rasterizer, picking), `support.js` (RNG, S-curves, colours),
    `params.js` (generated parameter table), `export.js` (OBJ).
- `data/` — bundled `.pla` plant libraries (from the GPL upstream repo) and the 3D object
  library. Treat these as original starting points; don't rewrite them casually.
- `plants/*.json` — lab plant snapshots (the whole plant plus lab view/output settings),
  with icons in `plants/thumbnails/`.
- `arrangements/*.json` — arrangements of linked plant files.
- `plant-lab.html`, `plant-lab.js`, `plant-lab-worker.js`, `plant-lab-guide.js`,
  `plant-lab.css`, `plant-lab-dark.css` — the live-reloading learning lab.
- `tools/plant-lab.mjs` — local lab server (fresh files, file watching, syntax checks,
  save/open/thumbnail routes, video recording through ffmpeg).
- `tools/render-video.mjs` — CLI renderer that grows/draws a plant with the same engine
  and pipes frames to ffmpeg.
- `tools/gen-params.py` — regenerates `src/model/params.js` from the parameter table.
- `tools/make-marble.py` — regenerates `textures/marble-*.png`, the lab title-bar tiles.
- `arrange.html`, `arrange.js`, `arrange.css` — multi-plant arrangement page, also served
  by the lab server.
- `how-plants-grow.html`, `rendering.html` — live explainers that read code excerpts from
  `src/` and draw demos with the real engine.
- `test/` — Node tests plus Chrome/Playwright browser tests and the Python reference
  comparison.
- `vendor/98.css/` — Win98 UI stylesheet (MIT). `fonts/`, `icons/`, `textures/` — assets.

## Engine invariants to respect

- Plants grow from a stored random seed, so **the order of every random call is part of
  the `.pla` file format**. Reordering RNG calls changes how saved plants grow. Keep the
  original's oddities (see comments in `parts.js` / `plant.js`) unless intentionally changing
  behavior.
- The engine is checked against the patched upstream Python; small typos can silently grow
  a different plant. Run the tests after engine changes.
- Default behavior must stay pixel-for-pixel unchanged for bundled plants. New drawing or
  growth features should be opt-in (examples: `overgrowth` defaults off and is not saved in
  `.pla`; `Raster.lineSmooth` defaults off).
- Angles in the engine are mostly in 256 steps per full turn, not degrees.
- `.pla` files are Windows-1252/CRLF text, with parameter IDs in `[brackets]`; colours are
  Windows `TColor` `0x00BBGGRR`.

## Local development

No `.env` files or secrets are used in this repo. Environment: Node (v24 installed),
Python 3, ffmpeg (9 installed), and a local Playwright install in another repo.

```sh
# Main app at http://127.0.0.1:8123/plantstudio-main.html
python3 -m http.server 8123 --bind 127.0.0.1

# Plant lab (alias: plantlab), serves at http://127.0.0.1:8124/plant-lab.html
node tools/plant-lab.mjs                 # opens browser; --no-open, --port N optional
# In ~/.zshrc: alias plantlab='node ~/code/plantstudio-web/tools/plant-lab.mjs'

# Video render (alias: plantvideo), needs ffmpeg
node tools/render-video.mjs --list
node tools/render-video.mjs phlox --size 3840x2160
# alias plantvideo='node ~/code/plantstudio-web/tools/render-video.mjs'

# Tests
node test/smoke.mjs          # every bundled plant grows and draws
node test/roundtrip.mjs      # saving/copying changes nothing
node test/features.mjs       # posing, OBJ export, wizard, editor logic
node test/browser-check.mjs http://127.0.0.1:8123/plantstudio-main.html /tmp/shots
node test/browser-features.mjs http://127.0.0.1:8123/plantstudio-main.html /tmp/shots
```

Browser tests currently import Playwright from
`/Users/amad/code/wayback-scraper/node_modules/playwright/index.mjs`; update that import if
moving machines. The reference comparison in `test/reference/run.py` needs the upstream
PlantStudio repo and Python 3; read the top of that file before running third-party code.

### Plant lab workflow

- Edit real files under `src/` and `data/`; the lab server watches them, checks syntax with
  `node --check` and tells the page to reload the engine in a Web Worker. Broken code keeps
  the last good picture up and shows the error line.
- The lab never writes `.pla` libraries by default; Save writes plant snapshots under
  `plants/` and arrangement files under `arrangements/` through server endpoints. The lab
  needs `tools/plant-lab.mjs` running — it is not a static-only page. It is intentionally
  not deployed to the public site.
- Editor links use `vscodium://` (VSCodium is the editor installed here); the lab settings
  can also pick VS Code, Cursor, Zed, JetBrains or copy `file:line`.
- Lab/server features use `/lab/...` routes including `/lab/events` (SSE), `/lab/status`,
  `/lab/plant/*`, `/lab/arrange/*`, `/lab/watch`, `/lab/libraries`, `/lab/video/*`.
  server has no extra npm deps; video recording shells out to ffmpeg.
- `arrange.html` uses the same `/lab/watch` and arrangement routes; links plant files by
  path (both relative and absolute are saved) and updates open arrangements when a plant
  changes.

## Git workflow

- Remote: `github.com/amad-a/plantstudio-web.git`. `origin` is set to the SSH URL because
  HTTPS pushes lacked credentials; plain `git push` works over SSH. If it doesn't, use
  `git push git@github.com:amad-a/plantstudio-web.git <branch>`.
- Run tests before committing engine or lab changes. Keep experimental engine edits on a
  branch; only pushed commits on `main` reach the website.
- The website deploys from `origin/main` on GitHub, not from local files.

## Server deployment

- Host: `deploy@167.233.141.19` (also used by other projects). Production site:
  `https://amadansari.net/plantstudio/`.
- Nginx serves `/var/www/amadansari.net` statically; `/plantstudio/` has
  `location /plantstudio/ { autoindex on; }`. The site's home page does not link to
  PlantStudio (intentional).
- `/var/www/amadansari.net/plantstudio` is a **sparse git checkout** of the GitHub repo:
  - bareish git dir: `~/repos/plantstudio-web.git` (outside web root, so `.git` isn't
    web-accessible)
  - sparse checkout excludes `/test/`, `/tools/`, and `/plant-lab*` (lab server/pages stay
    local; `lab-fullscreen.js` is deployed because `arrange.html` uses it)
  - `origin` points at GitHub; checking out `main`
- Update script: `~/bin/plantstudio-update` (on server). It warns if files were hand-edited,
  fetches GitHub, hard-resets the worktree to `origin/main`, and prints commits pulled:

```sh
# from local repo after committing and pushing main
git push origin main
ssh deploy@167.233.141.19 '$HOME/bin/plantstudio-update'

# verify
curl -sI https://amadansari.net/plantstudio/plantstudio-main.html | head -1
ssh deploy@167.233.141.19 'git --git-dir=$HOME/repos/plantstudio-web.git log --oneline -1'
```

- Never edit files directly on the server; they will be overwritten by the next update.
- If nginx config must change, it needs root (`sudo`) on the server; existing config
  already handles `/plantstudio/`. Avoid touching other sites on the same host/server.
- Static-only public site: lab saving and `/lab/*` APIs only work with local
  `tools/plant-lab.mjs`; video rendering is local via ffmpeg (`plantvideo` alias).
- `videos/` and `fonts/abc-areal/` are gitignored; don't commit rendered videos or locally
  licensed fonts.
