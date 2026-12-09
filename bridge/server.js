// JCode bridge for Termux: runs the unchanged main.js against a stand-in for Electron
// and serves the same interface to the Android app over localhost.
const Module = require('module');
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TOKEN = process.env.JCODE_TOKEN || '';
if (TOKEN.length < 32) { console.error('JCODE_TOKEN не задан'); process.exit(2); }
const PORT = Number(process.env.JCODE_PORT) || 8765;
const VERSION = process.env.JCODE_VERSION || 'dev';
const ROOT = path.join(__dirname, '..');
const DATA = process.env.JCODE_DATA || path.join(os.homedir(), '.jcode/data');
fs.mkdirSync(DATA, { recursive: true, mode: 0o700 });
Object.assign(process.env, { JCODE_DATA: DATA, JCODE_BRIDGE: '1', JCODE_NOVOICE: '1' });
process.env.JCODE_HINT ??= 'You are running on an Android phone inside Termux. Root, if the user granted it to Termux, is available through su.';

// events to the page; the tail is kept so a page that slept can catch up
const clients = new Set(), backlog = [];
let seq = 0;
const frame = (e) => `id: ${e.id}\ndata: ${e.data}\n\n`;
function broadcast(ch, msg) {
  const e = { id: ++seq, data: JSON.stringify({ ch, msg }) };
  backlog.push(e);
  if (backlog.length > 4000) backlog.shift();
  clients.forEach((res) => res.write(frame(e)));
}

// ----- the parts of Electron that main.js touches
const handlers = new Map();
const noop = () => {};
const paths = { userData: DATA, temp: os.tmpdir() };
const electron = {
  app: {
    setDesktopName: noop, setPath: (k, v) => { paths[k] = v; }, getPath: (k) => paths[k],
    requestSingleInstanceLock: () => true, exit: (c) => process.exit(c), quit: () => process.exit(0),
    whenReady: () => Promise.resolve(), on: noop,
  },
  BrowserWindow: class {
    webContents = { send: broadcast, setWindowOpenHandler: noop, on: noop };
    loadFile() {} once() {} show() {} hide() {} maximize() {} focus() {} setShape() {}
    isDestroyed() { return false; } isVisible() { return true; }
  },
  ipcMain: { handle: (n, f) => handlers.set(n, f), on: (n, f) => handlers.set(n, f) },
  shell: {
    openExternal: noop,
    async trashItem(file) {
      const bin = path.join(DATA, 'trash');
      fs.mkdirSync(bin, { recursive: true });
      fs.renameSync(file, path.join(bin, `${Date.now()}-${path.basename(file)}`));
    },
  },
  Menu: { setApplicationMenu: noop, buildFromTemplate: (t) => t },
  Tray: class { setToolTip() {} setContextMenu() {} on() {} },
};
const load = Module._load;
Module._load = function (request, parent, ...rest) {
  if (request === 'electron') return electron;
  if (request === './actions' && parent?.filename === path.join(ROOT, 'main.js')) return load.call(this, path.join(__dirname, 'actions.js'), parent, ...rest);
  return load.call(this, request, parent, ...rest);
};
require(path.join(ROOT, 'main.js'));

// ----- http
const STATIC = {
  '/': ['index.html', 'text/html'], '/style.css': ['style.css', 'text/css'], '/popup.js': ['popup.js', 'text/javascript'],
  '/renderer.js': ['renderer.js', 'text/javascript'], '/web.js': ['bridge/web.js', 'text/javascript'], '/mobile.css': ['bridge/mobile.css', 'text/css'],
};
const page = () => fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8')
  .replace('</head>', '<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">\n<link rel="stylesheet" href="mobile.css">\n</head>')
  .replace('<script src="popup.js"></script>', '<script src="web.js"></script>\n<script src="popup.js"></script>');

const same = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
const authorized = (req) => same(/(?:^|; )jc=([0-9a-f]+)/.exec(req.headers.cookie || '')?.[1] || '', TOKEN);
const HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`]);

http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  const end = (code, body = '', headers = {}) => { res.writeHead(code, { 'cache-control': 'no-store', ...headers }); res.end(body); };
  if (!HOSTS.has(req.headers.host)) return end(403); // DNS rebinding
  // lets the app make sure the port is really ours before it reveals the token
  if (url.pathname === '/hello') {
    const nonce = url.searchParams.get('n') || '';
    return end(200, JSON.stringify({ mac: crypto.createHmac('sha256', TOKEN).update(nonce).digest('hex'), version: VERSION }));
  }
  if (url.pathname === '/' && url.searchParams.has('t')) {
    if (!same(url.searchParams.get('t'), TOKEN)) return end(403);
    return end(302, '', { location: url.searchParams.has('overlay') ? '/?overlay=1' : '/', 'set-cookie': `jc=${TOKEN}; Path=/; HttpOnly; SameSite=Strict` });
  }
  if (!authorized(req)) return end(403);
  if (url.pathname === '/events') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
    res.write('retry: 1500\n\n');
    const last = Number(req.headers['last-event-id']) || 0;
    // an id from before a restart is larger than anything we have: send nothing old
    if (last && last <= seq) backlog.filter((e) => e.id > last).forEach((e) => res.write(frame(e)));
    clients.add(res);
    return req.on('close', () => clients.delete(res));
  }
  if (url.pathname === '/rpc' && req.method === 'POST') {
    if (req.headers['content-type'] !== 'application/json') return end(415);
    const chunks = [];
    let size = 0;
    req.on('data', (c) => { size += c.length; if (size > 16 << 20) req.destroy(); else chunks.push(c); });
    return req.on('end', async () => {
      try {
        const { name, args = [] } = JSON.parse(Buffer.concat(chunks));
        const f = handlers.get(name);
        if (!f) return end(404);
        if (name === 'saveImage') args[0] = Buffer.from(String(args[0]), 'base64');
        const result = await f({}, ...args);
        end(200, JSON.stringify({ result: result ?? null }), { 'content-type': 'application/json' });
      } catch (e) { console.error(e); end(500, JSON.stringify({ error: e.message })); }
    });
  }
  if (url.pathname === '/') return end(200, page(), { 'content-type': 'text/html; charset=utf-8' });
  const file = Object.hasOwn(STATIC, url.pathname) && STATIC[url.pathname];
  if (!file) return end(404);
  end(200, fs.readFileSync(path.join(ROOT, file[0])), { 'content-type': `${file[1]}; charset=utf-8` });
}).listen(PORT, '127.0.0.1', () => console.log(`JCode bridge ${VERSION}: 127.0.0.1:${PORT}`))
  .on('error', (e) => { console.error(e.message); process.exit(3); });
setInterval(() => clients.forEach((res) => res.write(': ping\n\n')), 20000);
