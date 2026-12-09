const { app, BrowserWindow, ipcMain, shell, Menu, Tray, screen, desktopCapturer } = require('electron');
const { spawn, execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const WIN = process.platform === 'win32';
const actions = require(WIN ? './actions-win' : './actions');
const vpn = require('./vpn')(app);
const opencode = require('./opencode');
const ollama = require('./ollama');
const uiTool = require('./uitool');

// Windows: the native installer or the npm package; both end in a real claude.exe, so no shell is involved
const CLAUDE = process.env.JCODE_CLAUDE || (WIN
  ? [path.join(os.homedir(), '.local/bin/claude.exe'), path.join(process.env.APPDATA || '', 'npm/node_modules/@anthropic-ai/claude-code/bin/claude.exe')]
    .find((f) => fs.existsSync(f)) || 'claude.exe'
  : [path.join(os.homedir(), '.local/share/jcode/bin/claude'), path.join(os.homedir(), '.local/bin/claude')]
    .find((f) => fs.existsSync(f)) || path.join(os.homedir(), '.local/bin/claude'));
const BRIDGE = !!process.env.JCODE_BRIDGE; // running inside Termux, see bridge/server.js
const SESSION_VARS = ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_CODE_CHILD_SESSION',
  'CLAUDE_CODE_SESSION_ATTENDED', 'CLAUDE_CODE_MESSAGING_SOCKET', 'CLAUDE_CODE_MESSAGING_TOKEN', 'CLAUDE_CODE_AGENT',
  'CLAUDE_CODE_CHILD_NOTES_DIR', 'CLAUDE_CODE_EXECPATH', 'CLAUDE_JOB_DIR', 'CLAUDE_PID', 'CLAUDE_EFFORT'];

// tests run beside the real app on their own profile
if (process.env.JCODE_DATA) app.setPath('userData', process.env.JCODE_DATA);
app.setDesktopName('jcode.desktop');
// Linux: under X11 (GNOME/Xorg, не Wayland) — принудительный x11, если wayland не активен
if (process.platform === 'linux' && !process.env.WAYLAND_DISPLAY) app.commandLine.appendSwitch('ozone-platform', 'x11');
if (!app.requestSingleInstanceLock()) app.exit(0);

// keeps the main conversation free while subagents work
const HINT = 'You are running inside JCode, a desktop GUI. When you launch subagents with the Agent tool, set run_in_background: true '
  + 'and then end your turn, so the user can keep talking to you; report their results when you are notified.';

let win, stateFile, state, commandsFile, tool;

// the screen without JCode's own panels, which cover a good part of it
async function captureScreen() {
  const { size, scaleFactor, id } = screen.getPrimaryDisplay();
  const w = Math.min(1600, Math.round(size.width * scaleFactor));
  send({ type: 'jcode_veil', on: true });
  try {
    await new Promise((r) => setTimeout(r, 350));
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: w, height: Math.round(w * size.height / size.width) } });
    const shot = (sources.find((s) => s.display_id === String(id)) || sources[0])?.thumbnail;
    if (!shot || shot.isEmpty()) throw new Error('система не отдала изображение экрана');
    return shot.toPNG();
  } finally { send({ type: 'jcode_veil', on: false }); }
}
const running = new Map(); // agent id -> { child, busy, restart, tasks }
const send = (msg) => win && !win.isDestroyed() && win.webContents.send('cli', msg);
const save = () => { stamp(); fs.writeFileSync(stateFile, JSON.stringify(state)); };

const agent = (id) => state.agents.find((a) => a.id === id);

// ----- OpenCode (free models), see opencode.js
// one backend for the whole app: every agent tab uses state.backend, not its own provider
const backend = () => state.backend || 'claude';
const ocModelOf = (a) => a.ocModel || state.ocModel || opencode.DEFAULT;
const stamp = () => { for (const a of state.agents) { a.provider = backend(); if (state.ocModel) a.ocModel = state.ocModel; } };
function startOc(a) {
  const run = { oc: true, busy: false, restart: false, stopped: false, tasks: new Set(), queue: Promise.resolve(), proc: null };
  run.child = { kill: () => { run.stopped = true; opencode.killTree(run.proc); } };
  running.set(a.id, run);
  return run;
}
function ocTurn(run, a, text) {
  run.queue = run.queue.then(async () => {
    // a run that was stopped to change the model or the session says nothing any more
    const emit = (m) => running.get(a.id) === run && send({ ...m, agent: a.id });
    try {
      const asked = a.ocSession ? text : `[Инструкция интерфейса JCode, не отвечай на неё: ${tool.hint()}]\n\n${text}`;
      await opencode.turn({ run, a, text: asked, want: ocModelOf(a), env: { ...cliEnv(), ...tool.env(a.id) }, emit, onSession: save });
    } catch (e) {
      emit({ type: 'result', subtype: 'error', is_error: true, result: e.message });
    }
    run.busy = false;
  });
  return run.queue;
}
ipcMain.handle('ocModels', () => opencode.models(cliEnv()));

function stop(id) {
  const run = running.get(id);
  if (!run) return;
  running.delete(id);
  run.child.kill();
}

const cliEnv = () => {
  const env = { ...process.env };
  SESSION_VARS.forEach((k) => delete env[k]);
  return env;
};

let usage = null, usageRun = null, usageAt = 0;
function refreshUsage() {
  usageRun ??= new Promise((done) => {
    const args = ['-p', '/usage', '--output-format', 'json', ...(BRIDGE ? [] : ['--safe-mode']), '--no-session-persistence', '--strict-mcp-config'];
    const proc = execFile(CLAUDE, args, { cwd: os.homedir(), env: cliEnv(), timeout: 60000 }, (error, stdout) => {
      let text = '';
      try { text = JSON.parse(stdout).result || ''; } catch {}
      const read = (label) => {
        const m = text.match(new RegExp(`${label}[^:\\n]*: (\\d+(?:\\.\\d+)?)% used(?: · resets ([^(\\n]+))?`));
        return m && { utilization: m[1] / 100, resets: (m[2] || '').trim() };
      };
      const five = read('Current session'), week = read('Current week \\(all models\\)');
      if (five || week) usage = { five, week, at: Date.now() };
      usageRun = null;
      usageAt = Date.now();
      const msg = { type: 'jcode_usage', usage, failed: !five && !week };
      send(msg);
      done(msg);
    });
    proc.stdin.end();
  });
  return usageRun;
}

// A CLI starts only with an agent's first prompt, so autostart costs no tokens.
function start(a) {
  const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
    '--include-partial-messages', '--disallowedTools', 'AskUserQuestion', '--append-system-prompt', [HINT, process.env.JCODE_HINT, tool.hint()].filter(Boolean).join(' ')];
  if (process.env.JCODE_PERMISSION) args.push('--permission-mode', process.env.JCODE_PERMISSION);
  // a local model: its own sessions, and a short prompt (no plugins, skills, MCP or CLAUDE.md) that fits its context
  const local = backend() === 'ollama', session = local ? 'olSessionId' : 'sessionId';
  if (local) args.push(...(BRIDGE ? [] : ['--safe-mode']), '--strict-mcp-config', '--tools', 'Bash,Read,Write,Edit,Glob,Grep', '--model', state.olModel);
  else if (a.model) args.push('--model', a.model);
  if (a[session]) args.push('--resume', a[session]);
  shareMemory(a.cwd);
  const proc = spawn(CLAUDE, args, { cwd: a.cwd, env: { ...cliEnv(), ...tool.env(a.id), ...(local ? ollama.claudeEnv(state.olModel) : {}) } });
  const run = { child: proc, busy: false, restart: false, tasks: new Set(), local };
  const mine = () => running.get(a.id) === run;
  let buf = '', err = '';
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', (chunk) => {
    if (!mine()) return;
    const lines = (buf + chunk).split('\n');
    buf = lines.pop();
    for (const line of lines) {
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      if (msg.type === 'system' && msg.subtype === 'init') { a[session] = msg.session_id; own(msg.session_id); save(); }
      if (msg.type === 'rate_limit_event') { if (local) continue; run.limited = msg.rate_limit_info?.status === 'rejected'; }
      if (msg.subtype === 'task_started') run.tasks.add(msg.task_id);
      if (msg.subtype === 'task_notification') run.tasks.delete(msg.task_id);
      send({ ...msg, agent: a.id });
      if (msg.type === 'result') {
        run.busy = false;
        if (run.restart && !run.tasks.size) stop(a.id); // plugins changed meanwhile; the next prompt resumes the session
        if (local) continue;
        if (msg.is_error && (run.limited || LIMIT.test(msg.result || ''))) limitHit(a, run);
        if (Date.now() - usageAt > 60000) refreshUsage();
      }
    }
  });
  proc.stderr.on('data', (d) => { err = (err + d).slice(-2000); });
  proc.stdin.on('error', () => {});
  const dead = (text) => {
    if (!mine()) return;
    running.delete(a.id);
    send({ type: 'jcode_exit', text, agent: a.id });
  };
  proc.on('error', (e) => dead(e.message));
  proc.on('close', (code) => dead(err.trim() || `claude завершился с кодом ${code}`));
  running.set(a.id, run);
  return run;
}

const write = (run, obj) => run.child.stdin.write(JSON.stringify(obj) + '\n');

// ----- one way in for every backend
const LIMIT = /hit your (\w+ )?limit|usage limit reached|limit will reset|out of extra usage/i;
const NAMES = { claude: 'Claude Code', opencode: 'OpenCode', ollama: 'Ollama' };
async function dispatch(a, content, plain) {
  let run = running.get(a.id);
  if (!run && backend() === 'ollama') {
    send({ type: 'jcode_wait', model: state.olModel || 'ollama', agent: a.id });
    try {
      const have = await ollama.installed();
      if (!have.length) throw new Error('Нет ни одной локальной модели: откройте «Модели» (🧠) и скачайте.');
      if (!have.some((x) => x.name === state.olModel)) { state.olModel = have[0].name; save(); }
      await ollama.ensure();
    } catch (e) { return send({ type: 'result', subtype: 'error', is_error: true, result: e.message, agent: a.id }); }
    run = running.get(a.id);
  }
  run ||= backend() === 'opencode' ? startOc(a) : start(a);
  run.busy = true;
  run.last = { content, plain };
  if (a.handoff) {
    content = [{ type: 'text', text: a.handoff }, ...content];
    plain = `${a.handoff}\n${plain}`;
    delete a.handoff;
  }
  if (run.oc) return ocTurn(run, a, plain).then(() => run.limited && limitHit(a, run));
  write(run, { type: 'user', message: { role: 'user', content } });
}

// the talk so far, for a backend that cannot open Claude's session
function handoff(a) {
  const dir = projectDir(a.cwd);
  let said = [];
  try {
    const file = path.join(dir, `${a.sessionId}.jsonl`), size = fs.statSync(file).size, tail = Math.min(size, 1 << 20);
    said = messages(slice(file, size - tail, tail)).slice(-6);
  } catch {}
  if (!said.length) return '';
  return `[Продолжаем разговор, начатый в другом бэкенде. Последние реплики, от старых к новым]\n${said.map((x) => `${x.role === 'user' ? 'Пользователь' : 'Ассистент'}: ${x.text.slice(0, 900)}`).join('\n')}\n[Конец выписки]\n`;
}

const retries = new Map(); // agent id -> the offered switch, waiting for «Да»
// where to go when the current backend has nothing left
async function spare() {
  const from = backend();
  const order = [state.fallback, 'opencode', 'ollama'].filter((b, i, all) => b !== from && all.indexOf(b) === i && b !== 'claude');
  for (const b of order) {
    if (b === 'opencode' && opencode.find()) return b;
    if (b === 'ollama' && ollama.find() && (await ollama.installed().catch(() => [])).length) return b;
  }
  return null;
}
function switchBackend(to) {
  state.backend = to;
  for (const [id, run] of [...running]) if (!run.busy && !run.tasks.size) stop(id);
  save();
}
async function limitHit(a, run) {
  const last = run.last, from = run.oc ? 'opencode' : 'claude';
  const to = backend() === from && last && state.onLimit !== 'off' ? await spare() : null;
  if (!to) return;
  const go = () => {
    if (from === 'claude') a.handoff = handoff(a);
    stop(a.id);
    switchBackend(to);
    dispatch(a, last.content, last.plain);
  };
  const auto = state.onLimit === 'auto';
  if (auto) retries.delete(a.id); else retries.set(a.id, go);
  send({ type: 'jcode_limit', agent: a.id, from: NAMES[from], to, toName: NAMES[to], auto });
  if (auto) go();
}
ipcMain.handle('limitGo', (_, id) => {
  const go = retries.get(id);
  retries.delete(id);
  go?.();
  return (stamp(), state);
});

ipcMain.handle('state', () => (stamp(), state));
ipcMain.handle('usage', () => refreshUsage());
// images go inline, everything else as a path for Claude to Read
const IMAGES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };
// ---------- кнопка «синхронизация памяти»: заново влить актуальный MEMORY.md в текущую сессию ----------
function memSyncPrompt() {
  const mem = path.join(projectDir(os.homedir()), 'memory');
  let index = '';
  try { index = fs.readFileSync(path.join(mem, 'MEMORY.md'), 'utf8'); }
  catch { return `[СИНХРОНИЗАЦИЯ ПАМЯТИ] Память не найдена: ${mem}`; }
  let recent = [];
  try {
    const cutoff = Date.now() - 7 * 24 * 3600e3;
    recent = fs.readdirSync(mem).filter((f) => f.endsWith('.md') && f !== 'MEMORY.md')
      .filter((f) => fs.statSync(path.join(mem, f)).mtimeMs > cutoff);
  } catch {}
  return `[СИНХРОНИЗАЦИЯ ПАМЯТИ] Перечитай память и зафиксируй актуальное состояние, чтобы не терять чат. `
    + `Хранилище: ${mem} (MEMORY.md + project_*/feedback_*/reference_*; Claude Code и OpenCode синхронизированы). `
    + `Ничего не менять и не запускать — коротко подтверди. Актуальные изменения фиксируй в этих же файлах.\n`
    + (recent.length ? `\nНедавно изменённые файлы (перечитай их):\n${recent.join('\n')}\n` : '')
    + `\n===MEMORY.md===\n${index}`;
}

function injectText(id, text) {
  const a = agent(id);
  if (a && text) dispatch(a, [{ type: 'text', text: String(text) }], String(text));
}
ipcMain.on('memSync', (_, id) => injectText(id, memSyncPrompt()));

ipcMain.on('prompt', (_, id, text, files = []) => {
  const a = agent(id);
  if (!a) return;
  const content = [], paths = [];
  for (const file of files) {
    const type = IMAGES[path.extname(file).slice(1).toLowerCase()];
    try {
      if (type && fs.statSync(file).size < 3.5e6) {
        content.push({ type: 'image', source: { type: 'base64', media_type: type, data: fs.readFileSync(file, 'base64') } });
        continue;
      }
    } catch {}
    paths.push(file);
  }
  const note = paths.length ? `\n\nПрикреплённые файлы:\n${paths.join('\n')}` : '';
  if (text || note) content.push({ type: 'text', text: String(text) + note });
  dispatch(a, content, [text, note].filter(Boolean).join(''));
});
// folder listing for the holographic file browser (native dialogs clash with the interface)
ipcMain.handle('ls', (_, dir) => {
  let at = path.resolve(dir || agent(state.active).cwd), entries;
  try { entries = fs.readdirSync(at, { withFileTypes: true }); } catch { at = os.homedir(); entries = fs.readdirSync(at, { withFileTypes: true }); }
  const list = entries.map((e) => {
    let isDir = e.isDirectory();
    if (e.isSymbolicLink()) try { isDir = fs.statSync(path.join(at, e.name)).isDirectory(); } catch {}
    return { name: e.name, path: path.join(at, e.name), dir: isDir };
  }).sort((x, y) => y.dir - x.dir || x.name.localeCompare(y.name));
  return { dir: at, parent: path.dirname(at), home: os.homedir(), list };
});
ipcMain.handle('saveImage', (_, data, ext) => {
  const file = path.join(app.getPath('temp'), `jcode-${Date.now()}.${String(ext).replace(/\W/g, '')}`);
  fs.writeFileSync(file, Buffer.from(data));
  return file;
});

// sessions of every project, straight from the CLI's transcripts: read in place, so Claude Code keeps them
const PROJECTS = process.env.JCODE_PROJECTS || path.join(os.homedir(), '.claude/projects');
const projectDir = (cwd) => path.join(PROJECTS, cwd.replace(/[^a-zA-Z0-9]/g, '-'));
const plain = (c) => typeof c === 'string' ? c : (c || []).filter((x) => x.type === 'text').map((x) => x.text).join('\n');
function messages(lines) {
  const out = [];
  for (const line of lines) {
    let m;
    try { m = JSON.parse(line); } catch { continue; }
    if (m.isSidechain || m.isMeta || m.isCompactSummary || (m.type !== 'user' && m.type !== 'assistant')) continue;
    const text = plain(m.message?.content).trim();
    if (text && !text.startsWith('<')) out.push({ role: m.type, text });
  }
  return out;
}
function slice(file, from, size) {
  const fd = fs.openSync(file), buf = Buffer.alloc(size);
  const n = fs.readSync(fd, buf, 0, size, from);
  fs.closeSync(fd);
  return buf.toString('utf8', 0, n).split('\n');
}
const known = new Map(); // session id -> { file, cwd, at, title, headless }
// sessions JCode started itself: the CLI marks them 'sdk-cli', just like throwaway scripted runs
const own = (id) => { if (id && !state.own.includes(id)) state.own.push(id); };
function describe(file, at) {
  const lines = slice(file, 0, 262144);
  let cwd, entry;
  for (const line of lines) {
    let m;
    try { m = JSON.parse(line); } catch { continue; }
    cwd ||= m.cwd;
    entry ||= m.entrypoint;
    if (cwd && entry) break;
  }
  const first = messages(lines).find((m) => m.role === 'user');
  const title = first && `${new Date(at).toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit' })} · ${first.text.replace(/\s+/g, ' ').slice(0, 60)}`;
  return { file, cwd, at, title, headless: entry === 'sdk-cli' };
}
function scan(all) {
  const list = [];
  let headless = 0;
  let dirs = [];
  try { dirs = fs.readdirSync(PROJECTS); } catch {}
  for (const dir of dirs) {
    if (dir.startsWith('-tmp-')) continue; // summarizer and other throwaway runs
    try {
      for (const f of fs.readdirSync(path.join(PROJECTS, dir))) {
        if (!f.endsWith('.jsonl')) continue;
        const id = f.slice(0, -6), file = path.join(PROJECTS, dir, f), at = fs.statSync(file).mtimeMs;
        let s = known.get(id);
        if (s?.at !== at) known.set(id, s = describe(file, at));
        if (!s.title || !s.cwd || s.cwd.includes('/.claude/jobs/') || !fs.existsSync(s.cwd)) continue;
        // scripted and agent runs flood the list; they stay hidden unless asked for
        if (s.headless && !state.own.includes(id)) { headless++; if (!all) continue; }
        list.push({ id, cwd: s.cwd, at, title: s.title });
      }
    } catch {}
  }
  return { list: list.sort((a, b) => b.at - a.at), headless };
}
ipcMain.handle('sessions', (_, all) => scan(all));
// to the system trash, so a wrong click can be undone
ipcMain.handle('sessionDelete', async (_, id) => {
  const s = known.get(id);
  if (!s) return { error: 'сессия не найдена', state };
  const holders = state.agents.filter((a) => a.sessionId === id);
  if (holders.some((a) => running.get(a.id)?.busy || running.get(a.id)?.tasks.size)) return { error: 'агент сейчас работает в этой сессии', state };
  try {
    holders.forEach((a) => { stop(a.id); a.sessionId = null; });
    await shell.trashItem(s.file);
    const extra = s.file.slice(0, -6); // subagent transcripts of this session
    if (fs.existsSync(extra)) await shell.trashItem(extra);
  } catch (e) { save(); return { error: e.message, state }; }
  known.delete(id);
  state.own = state.own.filter((x) => x !== id);
  save();
  return { state, cleared: holders.map((a) => a.id) };
});

// slash commands known before the first message: the user's and the project's own commands and skills
ipcMain.handle('slash', (_, id) => {
  const found = new Set();
  for (const root of [os.homedir(), agent(id)?.cwd].filter(Boolean)) {
    for (const kind of ['commands', 'skills']) {
      let files = [];
      try { files = fs.readdirSync(path.join(root, '.claude', kind), { recursive: kind === 'commands' }); } catch {}
      for (const f of files.map(String)) {
        if (kind === 'skills') { if (fs.existsSync(path.join(root, '.claude', kind, f, 'SKILL.md'))) found.add(f); }
        else if (f.endsWith('.md')) found.add(f.slice(0, -3).replace(/\//g, ':'));
      }
    }
  }
  return [...found];
});
ipcMain.handle('history', (_, agentId, id) => {
  try {
    const { file } = known.get(id);
    const size = fs.statSync(file).size, tail = Math.min(size, 4 << 20);
    return messages(slice(file, size - tail, tail)).slice(-40);
  } catch { return []; }
});

// one memory for every project: an empty memory folder becomes a link to the home one
function shareMemory(cwd) {
  const home = path.join(projectDir(os.homedir()), 'memory'), own = path.join(projectDir(cwd), 'memory');
  if (own === home || !fs.existsSync(home)) return;
  try {
    const stat = fs.lstatSync(own, { throwIfNoEntry: false });
    if (stat) {
      if (!stat.isDirectory() || fs.readdirSync(own).length) return;
      fs.rmdirSync(own);
    } else fs.mkdirSync(path.dirname(own), { recursive: true });
    fs.symlinkSync(home, own, 'junction'); // the type matters on Windows only, where it needs no admin rights
  } catch (e) { console.error('memory link:', e.message); }
}

// voice sidecar: JSON lines both ways; without its venv the app simply stays silent
const VOICE = path.join(os.homedir(), '.local/share/jcode');
let voice = null, voiceReady = false;
const tell = (msg) => voice?.stdin.writable && voice.stdin.write(JSON.stringify(msg) + '\n');
function startVoice() {
  const python = path.join(VOICE, WIN ? 'venv/Scripts/python.exe' : 'venv/bin/python');
  if (process.env.JCODE_NOVOICE || !fs.existsSync(python)) return;
  // packaged builds run from app.asar, but a spawned script must be a real file on disk
  const script = __dirname.replace(/app\.asar([\\/]|$)/, 'app.asar.unpacked$1');
  voice = spawn(python, [path.join(script, 'voice.py'), path.join(VOICE, 'models')], { env: { ...process.env, JCODE_TTS: state.engine } });
  let buf = '';
  voice.stdout.setEncoding('utf8');
  voice.stdout.on('data', (chunk) => {
    const lines = (buf + chunk).split('\n');
    buf = lines.pop();
    for (const line of lines) {
      let m;
      try { m = JSON.parse(line); } catch { continue; }
      if (m.ev === 'ready') { voiceReady = true; tell({ cmd: 'wake', on: state.wake }); }
      if (m.ev === 'wake') reveal();
      if (win && !win.isDestroyed()) win.webContents.send('voice', m);
    }
  });
  voice.stderr.on('data', (d) => process.stderr.write(d));
  voice.stdin.on('error', () => {});
  voice.on('error', () => {});
  voice.on('close', () => { voice = null; voiceReady = false; });
}
ipcMain.on('voice', (_, msg) => tell(msg));
ipcMain.handle('voiceStatus', () => voiceReady);
ipcMain.on('hasVoice', (e) => { e.returnValue = !!voice; });
ipcMain.on('prefs', (_, p) => {
  for (const k of ['theme', 'tts', 'wake', 'engine', 'onLimit', 'fallback', 'eyes']) if (k in p) state[k] = p[k];
  if (p.eyes === false) tool.forget();
  if ('engine' in p) tell({ cmd: 'engine', name: p.engine });
  if ('wake' in p) tell({ cmd: 'wake', on: p.wake });
  save();
});
ipcMain.on('interrupt', (_, id) => {
  const run = running.get(id);
  if (run?.oc) run.child.kill();
  else if (run) write(run, { type: 'control_request', request_id: `int-${Date.now()}`, request: { subtype: 'interrupt' } });
});
ipcMain.handle('configure', (_, id, patch) => {
  const a = agent(id);
  if (a) {
    stop(id);
    if (typeof patch.model === 'string') a.model = patch.model;
    if (typeof patch.ocModel === 'string') state.ocModel = patch.ocModel;
    if (typeof patch.olModel === 'string') state.olModel = patch.olModel;
    if (patch.provider) switchBackend(['opencode', 'ollama'].includes(patch.provider) ? patch.provider : 'claude');
    if ('sessionId' in patch) {
      tool.forget(id);
      a[backend() === 'ollama' ? 'olSessionId' : 'sessionId'] = patch.sessionId;
      if (!patch.sessionId) a.olSessionId = a.ocSession = null;
      const cwd = known.get(patch.sessionId)?.cwd; // --resume only finds a session from its own folder
      if (cwd && fs.existsSync(cwd)) a.cwd = cwd;
    }
    save();
  }
  return state;
});
ipcMain.handle('setDir', (_, id, dir) => {
  const a = agent(id);
  if (a && dir !== a.cwd && fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory()) { stop(id); tool.forget(id); a.cwd = dir; a.sessionId = a.olSessionId = a.ocSession = null; save(); }
  return state;
});

// agents: independent CLI processes working side by side
function addAgent(from) {
  const id = Math.max(0, ...state.agents.map((a) => a.id)) + 1;
  state.agents.push({ id, cwd: from.cwd, model: from.model, sessionId: null, provider: from.provider, ocModel: from.ocModel });
  state.active = id;
}
ipcMain.handle('agentNew', () => { addAgent(agent(state.active)); save(); return state; });
ipcMain.handle('agentDelete', (_, id) => {
  const a = agent(id);
  if (!a) return state;
  stop(id);
  const i = state.agents.indexOf(a);
  state.agents.splice(i, 1);
  if (!state.agents.length) { state.agents.push({ id: id + 1, cwd: a.cwd, model: a.model, sessionId: null }); }
  if (!agent(state.active)) state.active = state.agents[Math.max(0, i - 1)].id;
  save();
  return state; // the transcript stays on disk and can be reopened from the sessions list
});
ipcMain.on('agentActive', (_, id) => { if (agent(id)) { state.active = id; save(); } });

// local models
const progress = (p) => send({ type: 'jcode_pull', ...p });
const olTry = async (fn) => { try { await fn(); return await ollama.status(); } catch (e) { return { ...await ollama.status(), failed: e.message }; } };
ipcMain.handle('olStatus', () => ollama.status());
ipcMain.handle('olInstall', () => olTry(() => ollama.install(progress)));
ipcMain.handle('olPull', (_, name) => olTry(async () => {
  await ollama.pull(String(name), (p) => progress({ model: name, ...p }));
  state.olModel ||= name;
  save();
}));
ipcMain.handle('olRemove', (_, name) => olTry(async () => {
  await ollama.remove(String(name));
  if (state.olModel === name) { state.olModel = ''; save(); }
}));

// Claude Code plugins
const claude = (args) => new Promise((resolve) => {
  execFile(CLAUDE, args, { cwd: os.homedir(), env: cliEnv(), timeout: 60000, maxBuffer: 16 << 20 },
    (error, stdout, stderr) => resolve({ ok: !error, stdout, stderr })).stdin.end();
});
let plugins = [];
ipcMain.handle('plugins', async () => {
  const r = await claude(['plugin', 'list', '--json']);
  try { plugins = JSON.parse(r.stdout); } catch { return { error: r.stderr.trim() || 'не удалось получить список плагинов' }; }
  return { list: plugins.map((p) => ({ id: p.id, name: p.displayName || p.id.split('@')[0], about: p.summary || p.id.split('@')[1] || '', enabled: !!p.enabled })) };
});
ipcMain.handle('pluginToggle', async (_, id, on) => {
  const p = plugins.find((x) => x.id === id);
  if (!p) return { error: 'неизвестный плагин' };
  const args = ['plugin', on ? 'enable' : 'disable', p.id];
  if (['user', 'project', 'local'].includes(p.scope)) args.push('-s', p.scope);
  const r = await claude(args);
  if (!r.ok) return { error: (r.stderr || r.stdout).trim().slice(0, 300) };
  p.enabled = on;
  for (const [agentId, run] of [...running]) if (run.busy || run.tasks.size) run.restart = true; else stop(agentId);
  return {};
});

// voice and typed commands
const loadCommands = () => { try { const l = JSON.parse(fs.readFileSync(commandsFile)); return Array.isArray(l) ? l : []; } catch { return []; } };
ipcMain.handle('commands', () => loadCommands());
ipcMain.handle('saveCommands', (_, list) => {
  const clean = list.map((c) => ({ phrase: String(c.phrase).trim(), type: ['open', 'shell', 'prompt'].includes(c.type) ? c.type : 'prompt', value: String(c.value).trim() }))
    .filter((c) => c.phrase && c.value);
  fs.writeFileSync(commandsFile, JSON.stringify(clean, null, 2));
  return clean;
});
ipcMain.handle('action', (_, name, arg) => actions.run(name, arg));
ipcMain.handle('custom', (_, phrase) => {
  const c = loadCommands().find((x) => x.phrase === phrase && x.type !== 'prompt');
  return c ? actions.custom(c) : null;
});

function reveal() {
  if (!win) return;
  win.show();
  // a transparent window cannot be maximized on Windows: cover the work area instead
  if (WIN) win.setBounds(screen.getPrimaryDisplay().workArea);
  else win.maximize();
  applyShape();
  win.focus();
}
// click-through everywhere except the cards (X11/XWayland)
let rects = null;
const applyShape = () => rects && win.setShape?.(rects);
ipcMain.on('shape', (_, list) => {
  rects = list.map((r) => ({ x: Math.max(0, Math.round(r.x)), y: Math.max(0, Math.round(r.y)), width: Math.round(r.width), height: Math.round(r.height) }));
  applyShape();
});
ipcMain.on('lookReply', (_, id, answer) => tool.answer(id, answer));
ipcMain.on('window', (_, action) => (action === 'hide' ? win.hide() : action === 'show' ? reveal() : app.quit()));
ipcMain.on('open', (_, url) => { if (/^https?:\/\//i.test(url)) shell.openExternal(url); });
// VPN (TUN): подписка + подключение через WireGuard
ipcMain.handle('vpnStatus', () => vpn.status());
ipcMain.handle('vpnAdd', (_, url) => vpn.add(url));
ipcMain.handle('vpnRemove', (_, id) => vpn.remove(id));
ipcMain.handle('vpnRefresh', (_, id) => vpn.refresh(id));
ipcMain.handle('vpnConnect', (_, id, node) => vpn.connect(id, node));
ipcMain.handle('vpnDisconnect', () => vpn.disconnect());
ipcMain.handle('vpnPrepare', () => vpn.prepare());
app.on('will-quit', () => { vpn.shutdown(); });

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  stateFile = path.join(app.getPath('userData'), 'state.json');
  const fallback = path.join(os.homedir(), 'Claude');
  try { state = JSON.parse(fs.readFileSync(stateFile)); } catch { state = {}; }
  commandsFile = path.join(app.getPath('userData'), 'commands.json');
  // the single chat of earlier versions becomes the first agent, session included
  if (!state.agents?.length) state.agents = [{ id: 1, cwd: state.cwd, model: state.model || '', sessionId: state.sessionId || null }];
  for (const a of state.agents) {
    if (!a.cwd || !fs.existsSync(a.cwd)) { a.cwd = fs.existsSync(fallback) ? fallback : os.homedir(); a.sessionId = null; }
  }
  if (!agent(state.active)) state.active = state.agents[0].id;
  state.backend ??= agent(state.active)?.provider === 'opencode' ? 'opencode' : 'claude';
  state.ocModel ??= '';
  state.olModel ??= '';
  state.onLimit ??= 'ask';
  state.fallback ??= 'opencode';
  state.eyes ??= true;
  tool = uiTool({ dir: app.getPath('userData'), capture: BRIDGE ? null : captureScreen, enabled: () => state.eyes,
    send: (msg) => { if (msg.type === 'jcode_look' && win && !win.isVisible()) reveal(); send(msg); } });
  tool.start();
  stamp();
  delete state.cwd; delete state.sessionId; delete state.model;
  state.own ??= state.agents.map((a) => a.sessionId).filter(Boolean);
  state.engine ??= 'xtts';
  state.theme ??= 'cappuccino';
  state.tts ??= true;
  state.wake ??= true;
  win = new BrowserWindow({
    width: 1280, height: 800, show: false,
    frame: false, transparent: true, backgroundColor: '#00000000', title: 'JCode',
    icon: path.join(__dirname, 'arc.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), sandbox: true },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.loadFile('index.html');
  // --hidden (autostart): wait in the tray until called
  win.once('ready-to-show', () => { if (!process.argv.includes('--hidden')) reveal(); });
  const tray = new Tray(path.join(__dirname, 'arc.png'));
  tray.setToolTip('J.A.R.V.I.S.');
  // autostart: install.sh writes it on Linux, here the tray holds the switch
  const autostart = (on) => app.setLoginItemSettings({ openAtLogin: on, args: ['--hidden'] });
  if (WIN && state.autostart === undefined) { state.autostart = true; autostart(true); save(); }
  tray.setContextMenu(Menu.buildFromTemplate([
    ...(WIN ? [{ label: 'Запускать при старте', type: 'checkbox', checked: state.autostart, click: (i) => { state.autostart = i.checked; autostart(i.checked); save(); } }] : []),
    { label: 'Показать', click: reveal },
    { label: 'Спрятать', click: () => win.hide() },
    { label: 'Выйти', click: () => app.quit() },
  ]));
  tray.on('click', () => (win.isVisible() ? win.hide() : reveal()));
  global.tray = tray;
  startVoice();
  setInterval(refreshUsage, 5 * 60 * 1000);
});
app.on('second-instance', reveal);
app.on('window-all-closed', () => app.quit());
app.on('quit', () => { [...running.keys()].forEach(stop); voice?.kill(); ollama.stop(); tool?.stop(); });
