#!/usr/bin/env node
// The local server for plant-lab.html: serves the repo with caching off, so an edited
// engine file is always fetched fresh, and tells the page when files under src/ or
// data/ change. It also checks each changed .js file with `node --check`, so a syntax
// error arrives with its file, line and column, and it serves the last commit's
// engine under /lab/head/ for the "compare with last commit" view.
//
// usage: node tools/plant-lab.mjs [--port 8124] [--no-open]

import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { watch } from 'node:fs';
import { execFile, spawn } from 'node:child_process';
import { dirname, extname, join, normalize, relative, resolve, sep } from 'node:path';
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
for (const folder of ['src', 'data']) {
  watch(join(ROOT, folder), { recursive: true }, (_, name) => {
    if (name && !/(^|\/)\.|~$|\.swp$/.test(name)) changed(`${folder}/${name.split(sep).join('/')}`);
  });
}
// The lab's own files reload the whole page.
watch(ROOT, (_, name) => {
  if (name && /^plant-lab[\w-]*\.(js|css|html)$/.test(name)) send({ type: 'page', file: name });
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
});
