// Local models through Ollama. JCode runs its own server on a private port, and Claude Code talks to its
// Anthropic-compatible API, so a local model keeps the agent's tools.
const { spawn, execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const DIR = process.env.JCODE_OLLAMA_DIR || path.join(os.homedir(), '.local/share/jcode/ollama');
const PORT = Number(process.env.JCODE_OLLAMA_PORT) || 11435;
const PHONE = !!process.env.JCODE_BRIDGE;
const CONTEXT = PHONE ? 16384 : 32768; // Claude Code's own prompt and tools need room
// sizes are the real download sizes from the registry, December 2026; refreshed live when the list is shown
const CATALOG = [
  { name: 'qwen3.5:0.8b', gb: 1.3, about: 'самая лёгкая, для проверки и простых вопросов' },
  { name: 'qwen3.5:2b', gb: 2.7, about: 'лёгкая, телефон от 8 ГБ' },
  { name: 'qwen3.5:4b', gb: 3.3, about: 'компромисс: инструменты и зрение' },
  { name: 'qwen3.5:9b', gb: 6.6, about: 'заметно умнее' },
  { name: 'gpt-oss:20b', gb: 13.8, about: 'сильная, без зрения' },
  { name: 'qwen3-coder:30b', gb: 18.6, about: 'для кода, медленно без большой видеокарты' },
];

const run = (cmd, args, opt = {}) => new Promise((resolve) => execFile(cmd, args, { timeout: 15000, maxBuffer: 4 << 20, ...opt },
  (error, stdout, stderr) => resolve({ ok: !error, stdout: String(stdout), stderr: String(stderr) })));

function find() {
  const own = path.join(DIR, 'bin', 'ollama');
  if (fs.existsSync(own)) return own;
  const exe = process.platform === 'win32' ? 'ollama.exe' : 'ollama';
  return (process.env.PATH || '').split(path.delimiter).map((d) => path.join(d, exe)).find((f) => fs.existsSync(f));
}

// ----- what this machine can carry
async function hardware() {
  const ram = os.totalmem() / 2 ** 30;
  const r = await run('nvidia-smi', ['--query-gpu=name,memory.total,memory.free', '--format=csv,noheader,nounits']);
  const [name, total, free] = r.ok ? r.stdout.split('\n')[0].split(',').map((s) => s.trim()) : [];
  return { ram, gpu: name ? { name, total: total / 1024, free: free / 1024 } : null, phone: PHONE };
}
function fit(m, hw) {
  const need = m.gb * 1.15 + (hw.phone ? .8 : 1.2); // weights and the context
  if (hw.phone) return need <= hw.ram * .4 ? 'cpu' : 'no';
  if (hw.gpu && need <= hw.gpu.free) return 'gpu';
  return need <= (hw.gpu?.free || 0) + hw.ram * .5 ? 'cpu' : 'no';
}
// the biggest that lives on the video card; without one, a model that a processor can still run at a usable pace
function recommend(hw) {
  const ok = CATALOG.filter((m) => fit(m, hw) !== 'no');
  const gpu = ok.filter((m) => fit(m, hw) === 'gpu' && m.gb >= 2);
  const limit = hw.phone ? (hw.ram >= 11 ? 3.5 : 2.8) : 3.5;
  return (gpu.at(-1) || ok.filter((m) => m.gb <= limit).at(-1) || ok[0] || CATALOG[0]).name;
}

// ----- the server
const request = (method, url, body, onLine, timeout = 20000) => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port: PORT, path: url, method, timeout, headers: { 'content-type': 'application/json' } }, (res) => {
    let buf = '', last = null;
    res.setEncoding('utf8');
    res.on('data', (chunk) => {
      buf += chunk;
      const lines = buf.split('\n');
      buf = lines.pop();
      for (const l of lines) try { last = JSON.parse(l); onLine?.(last); } catch {}
    });
    res.on('end', () => {
      try { if (buf.trim()) { last = JSON.parse(buf); onLine?.(last); } } catch {}
      if (res.statusCode >= 400) reject(new Error(last?.error || `ollama: ${res.statusCode}`)); else resolve(last);
    });
  });
  req.on('error', reject);
  req.on('timeout', () => req.destroy(new Error('ollama не отвечает')));
  req.end(body ? JSON.stringify(body) : undefined);
});
const alive = () => request('GET', '/api/version', null, null, 1500).then(() => true, () => false);

let server = null, starting = null;
function ensure() {
  starting ??= (async () => {
    if (await alive()) return;
    const bin = find();
    if (!bin) throw new Error('Ollama не установлена: откройте «Модели» (🧠) и установите.');
    let log = '';
    server = spawn(bin, ['serve'], { env: { ...process.env, OLLAMA_HOST: `127.0.0.1:${PORT}`, OLLAMA_CONTEXT_LENGTH: String(CONTEXT), OLLAMA_KEEP_ALIVE: '5m' }, stdio: ['ignore', 'ignore', 'pipe'] });
    server.stderr.on('data', (d) => { log = (log + d).slice(-1500); });
    server.on('error', (e) => { log = e.message; });
    server.on('close', () => { server = null; });
    for (let i = 0; i < 60; i++) {
      await new Promise((r) => setTimeout(r, 500));
      if (await alive()) return;
      if (!server) break;
    }
    throw new Error('Ollama не запустилась: ' + log.split('\n').slice(-3).join(' '));
  })().finally(() => { starting = null; });
  return starting;
}
const stop = () => { server?.kill(); server = null; };

const installed = async () => {
  if (!find()) return [];
  await ensure();
  return ((await request('GET', '/api/tags'))?.models || []).map((m) => ({ name: m.name, gb: m.size / 1e9 }));
};
const remove = async (name) => { await ensure(); await request('DELETE', '/api/delete', { model: name }); };

async function pull(name, progress) {
  await ensure();
  let failed = '';
  await request('POST', '/api/pull', { model: name }, (m) => {
    if (m.error) failed = m.error;
    progress({ status: m.status, done: m.completed || 0, total: m.total || 0 });
  }, 10 * 60000);
  if (failed) throw new Error(failed);
}

async function sizes() {
  await Promise.all(CATALOG.map(async (m) => {
    if (m.live) return;
    const [name, tag] = m.name.split(':');
    try {
      const r = await fetch(`https://registry.ollama.ai/v2/library/${name}/manifests/${tag}`, { headers: { accept: 'application/vnd.docker.distribution.manifest.v2+json' }, signal: AbortSignal.timeout(6000) });
      m.gb = (await r.json()).layers.reduce((n, l) => n + l.size, 0) / 1e9;
      m.live = true;
    } catch {}
  }));
}

// ----- installing the server itself
let asset; // { url, size, sha256 } of the release for this computer
async function release() {
  if (PHONE) return { how: 'pkg', note: 'пакет Termux (pkg install ollama)' };
  if (process.platform !== 'linux') return { how: 'manual', note: 'установите с https://ollama.com/download', url: 'https://ollama.com/download' };
  if (!asset) {
    const name = `ollama-linux-${process.arch === 'arm64' ? 'arm64' : 'amd64'}.tar.zst`;
    const r = await run('curl', ['-fsSL', '--max-time', '20', 'https://api.github.com/repos/ollama/ollama/releases/latest']);
    const found = r.ok && JSON.parse(r.stdout).assets.find((a) => a.name === name);
    if (!found) return { how: 'manual', note: 'не удалось узнать, что скачивать (GitHub недоступен)', url: 'https://ollama.com/download' };
    asset = { how: 'download', url: found.browser_download_url, size: found.size, sha256: found.digest?.replace('sha256:', '') };
  }
  return asset;
}
async function install(progress) {
  const r = await release();
  if (r.how === 'manual') throw new Error(r.note);
  if (r.how === 'pkg') {
    progress({ status: 'pkg install ollama', done: 0, total: 0 });
    const p = await run('pkg', ['install', '-y', 'ollama'], { timeout: 10 * 60000 });
    if (!p.ok) throw new Error(p.stderr.trim().slice(-300) || 'pkg не смог установить ollama');
    return;
  }
  fs.mkdirSync(DIR, { recursive: true });
  const file = path.join(DIR, 'download.tar.zst');
  const tick = setInterval(() => progress({ status: 'скачиваю Ollama', done: fs.statSync(file, { throwIfNoEntry: false })?.size || 0, total: r.size }), 1000);
  try {
    // a stalled connection is dropped and the download goes on from where it stopped
    let d;
    for (let i = 0; i < 40 && !d?.ok && !(d && fs.statSync(file, { throwIfNoEntry: false })?.size >= r.size); i++) {
      d = await run('curl', ['-fsSL', '-C', '-', '--speed-limit', '200000', '--speed-time', '20', '-o', file, r.url], { timeout: 60 * 60000 });
    }
    if ((fs.statSync(file, { throwIfNoEntry: false })?.size || 0) < r.size) throw new Error('скачивание прервалось (нажмите ещё раз, продолжится): ' + d.stderr.trim().slice(-200));
  } finally { clearInterval(tick); }
  if (r.sha256) {
    progress({ status: 'проверяю', done: 0, total: 0 });
    const sum = await run('sha256sum', [file], { timeout: 5 * 60000 });
    if (!sum.stdout.startsWith(r.sha256)) { fs.rmSync(file); throw new Error('контрольная сумма не совпала, файл удалён'); }
  }
  progress({ status: 'распаковываю', done: 0, total: 0 });
  const x = await run('tar', ['--zstd', '-xf', file, '-C', DIR], { timeout: 10 * 60000 });
  if (!x.ok) throw new Error('не распаковалось: ' + x.stderr.trim().slice(-200));
  fs.rmSync(file);
}

// what Claude Code needs to talk to the local server instead of Anthropic
const claudeEnv = (model) => ({
  ANTHROPIC_BASE_URL: `http://127.0.0.1:${PORT}`, ANTHROPIC_AUTH_TOKEN: 'ollama', ANTHROPIC_API_KEY: '',
  ANTHROPIC_MODEL: model, ANTHROPIC_DEFAULT_HAIKU_MODEL: model, CLAUDE_CODE_SUBAGENT_MODEL: model,
  CLAUDE_CODE_MAX_OUTPUT_TOKENS: '4096', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', CLAUDE_CODE_ATTRIBUTION_HEADER: '0',
  NO_PROXY: '127.0.0.1,localhost,::1', no_proxy: '127.0.0.1,localhost,::1',
});

async function status() {
  const [hw, from] = await Promise.all([hardware(), find() ? null : release().catch((e) => ({ how: 'manual', note: e.message })), sizes()]);
  let list = [], error = '';
  try { list = await installed(); } catch (e) { error = e.message; }
  return {
    found: !!find(), error, hw, context: CONTEXT,
    install: from && { how: from.how, gb: from.size ? from.size / 1e9 : 0, note: from.note || '' },
    installed: list, recommended: recommend(hw),
    catalog: CATALOG.map((m) => ({ name: m.name, gb: m.gb, about: m.about, fit: fit(m, hw) })),
  };
}

module.exports = { status, install, pull, remove, ensure, installed, stop, claudeEnv, find, hardware, recommend };
