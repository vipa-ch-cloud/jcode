// OpenCode (free models): one process per turn, its events are translated to the Claude Code stream the interface knows.
// Each run gets its own server (--standalone): through the background service of OpenCode Desktop, which has none of
// JCode's environment, free models failed or stayed silent without a word.
const { spawn, execFile, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const WIN = process.platform === 'win32';

const DEFAULT = 'opencode/deepseek-v4.1-flash-free'; // measured: answers in 2-5 s, in the language asked, uses tools
const SPARE = ['opencode/mimo-v2.6-flash-free', 'opencode/flint-40b-free', 'opencode/big-pickle'];
const FIRST = (Number(process.env.JCODE_OC_FIRST) || (WIN ? 90 : 45)) * 1000; // nothing at all yet: retry elsewhere
const IDLE = (Number(process.env.JCODE_OC_IDLE) || (WIN ? 600 : 180)) * 1000; // fell silent half way: stop, never replay
const TOOLS = { shell: 'Bash', bash: 'Bash', read: 'Read', write: 'Write', edit: 'Edit', grep: 'Grep', glob: 'Glob', webfetch: 'WebFetch', websearch: 'WebSearch', task: 'Agent', subagent: 'Agent' };
const short = (m) => m.replace(/^opencode\//, '');

let found, standalone, list = null;
function find() {
  if (found && fs.existsSync(found)) return found;
  const home = os.homedir(), exe = WIN ? '.exe' : '';
  found = [process.env.JCODE_OPENCODE, path.join(home, '.local/share/jcode/bin/opencode' + exe), path.join(home, '.local/share/jcode/opencode-cli' + exe), path.join(home, '.opencode/bin/opencode' + exe),
    path.join(home, '.local/bin/opencode' + exe), ...(process.env.PATH || '').split(path.delimiter).map((d) => path.join(d, 'opencode' + exe))]
    .find((f) => f && fs.existsSync(f));
  return found;
}
const models = (env) => new Promise((resolve) => {
  const bin = find();
  if (!bin) return resolve({ found: false, models: [] });
  if (list?.length) return resolve({ found: true, models: list });
  execFile(bin, ['models'], { timeout: 30000, env }, (e, out) => {
    list = e ? [] : out.split('\n').map((s) => s.trim()).filter((s) => /^[\w.-]+\/\S+$/.test(s));
    resolve({ found: true, models: list });
  });
});

// every process below pid, Linux and Termux only
function below(pid) {
  const kids = new Map();
  let names = [];
  try { names = fs.readdirSync('/proc'); } catch {}
  for (const n of names) {
    if (!/^\d+$/.test(n)) continue;
    try {
      const stat = fs.readFileSync(`/proc/${n}/stat`, 'utf8');
      const parent = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]);
      (kids.get(parent) || kids.set(parent, []).get(parent)).push(Number(n));
    } catch {}
  }
  const out = [];
  for (const queue = [pid]; queue.length;) for (const k of kids.get(queue.pop()) || []) { out.push(k); queue.push(k); }
  return out;
}
// a shell command in progress is not silence: something runs that is not opencode itself
const working = (pid) => below(pid).some((p) => {
  try { return !fs.readFileSync(`/proc/${p}/cmdline`, 'utf8').split('\0')[0].includes('opencode'); } catch { return false; }
});
function killTree(proc) {
  if (!proc?.pid || proc.exitCode !== null) return;
  if (WIN) { try { execFileSync('taskkill', ['/T', '/F', '/PID', String(proc.pid)]); } catch {} return; }
  const all = [...below(proc.pid), proc.pid];
  const signal = (sig) => {
    try { process.kill(-proc.pid, sig); } catch {}
    for (const p of all) try { process.kill(p, sig); } catch {}
  };
  signal('SIGTERM');
  setTimeout(() => signal('SIGKILL'), 2000).unref();
}

const resting = new Map(); // model -> until when it is not worth trying (limit, region)
const chain = (want) => {
  const all = [want, DEFAULT, ...SPARE].filter((m, i, a) => a.indexOf(m) === i && (!list?.length || list.includes(m)));
  const awake = all.filter((m) => (resting.get(m) || 0) < Date.now());
  return (awake.length ? awake : all.length ? all : [want]).slice(0, 4);
};

// one try with one model; resolves with what happened, never rejects
function attempt({ bin, run, a, model, text, env, emit, onSession }) {
  return new Promise((resolve) => {
    const args = ['run', ...(standalone ? ['--standalone'] : []), '--format', 'json', '--auto', '-m', model];
    if (a.ocSession) args.push('-s', a.ocSession);
    args.push('--', text); // a request that starts with a dash is not an option
    const proc = spawn(bin, args, { cwd: a.cwd, env, detached: !WIN, stdio: ['ignore', 'pipe', 'pipe'] });
    run.proc = proc;
    let buf = '', err = '', kind = '', last = '', n = 0, acted = false, heard = Date.now(), silent = false, done = false;
    emit({ type: 'jcode_wait', model: short(model) });
    const dog = setInterval(() => {
      if (!WIN && working(proc.pid)) heard = Date.now();
      if (Date.now() - heard < (acted ? IDLE : FIRST)) return;
      silent = true;
      killTree(proc);
    }, 2000);
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk) => {
      const lines = (buf + chunk).split('\n');
      buf = lines.pop();
      for (const line of lines) {
        let m;
        try { m = JSON.parse(line); } catch { continue; }
        if (m.sessionID && m.sessionID !== a.ocSession) { a.ocSession = m.sessionID; onSession(); }
        if (m.type !== 'step_start') heard = Date.now();
        const p = m.part || {};
        const id = `oc-${m.sessionID}-${p.messageID || n}`;
        if (m.type === 'tool_use') {
          acted = true;
          const name = TOOLS[p.tool] || p.tool, i = p.state?.input || {};
          const input = { ...i, file_path: i.filePath || i.path || i.file };
          if (p.tool === 'edit') Object.assign(input, { old_string: i.oldString ?? '', new_string: i.newString ?? '' });
          emit({ type: 'assistant', message: { id: `${id}-${p.id}`, content: [{ type: 'tool_use', id: p.id, name, input }] } });
          const out = typeof p.state?.output === 'string' ? p.state.output : JSON.stringify(p.state?.output ?? p.state?.error ?? '');
          emit({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: p.id, content: out, is_error: p.state?.status === 'error' }] } });
        } else if (m.type === 'text' && p.text) {
          acted = true;
          last = p.text;
          emit({ type: 'assistant', message: { id: `${id}-t${n++}`, content: [{ type: 'text', text: p.text }] } });
        } else if (m.type === 'step_finish' && p.tokens) {
          emit({ type: 'stream_event', event: { type: 'message_start', message: { id: `oc-u${Date.now()}`, usage: { input_tokens: p.tokens.input || 0, cache_read_input_tokens: p.tokens.cache?.read || 0 } } } });
          emit({ type: 'stream_event', event: { type: 'message_delta', usage: { output_tokens: p.tokens.output || 0 } } });
        } else if (m.type === 'error') {
          err = m.error?.message || m.message || JSON.stringify(m.error || m).slice(0, 300);
          kind = m.error?.type || '';
        }
      }
    });
    proc.stderr.on('data', (d) => { if (!kind) err = (err + d).slice(-1500); });
    const end = (code, why) => {
      if (done) return;
      done = true;
      clearInterval(dog);
      run.proc = null;
      resolve({ code, silent, acted, last, kind, error: why || err.trim() });
    };
    proc.on('error', (e) => end(1, e.message));
    proc.on('close', (code) => end(code ?? 1));
  });
}

// the whole turn: the chosen model, then the spare ones while nothing has happened yet
async function turn({ run, a, text, want, env, emit, onSession }) {
  const bin = find();
  run.limited = false;
  const finish = (failed, result, extra) => emit({ type: 'result', subtype: failed ? 'error' : 'success', is_error: failed, result, total_cost_usd: 0, usage: {}, ...extra });
  if (!bin) return finish(true, 'OpenCode не найден. Установите его (https://opencode.ai) или задайте путь в JCODE_OPENCODE.');
  if (standalone === undefined) {
    standalone = await new Promise((r) => execFile(bin, ['run', '--help'], { timeout: 30000, env }, (e, out, errOut) => r(/--standalone/.test(out + errOut))));
  }
  if (!list) await models(env);
  run.stopped = false;
  const queue = chain(want), tried = [];
  let limited = 0;
  for (let i = 0; i < queue.length; i++) {
    if (run.stopped) break;
    const model = queue[i];
    const r = await attempt({ bin, run, a, model, text, env, emit, onSession });
    if (run.stopped) break;
    if (!r.silent && (r.code === 0 || r.last)) return finish(false, r.last);
    const quota = r.kind === 'provider.free-limit', region = r.kind === 'provider.auth';
    if (quota) limited++;
    if (quota || region) resting.set(model, Date.now() + (quota ? 10 : 60) * 60000);
    else if (r.silent) resting.set(model, Date.now() + 5 * 60000);
    const why = r.silent ? 'молчит' : quota ? 'бесплатный лимит исчерпан' : region ? 'недоступна в регионе' : 'ошибка';
    tried.push(`${short(model)}: ${r.silent ? why : r.error.slice(0, 200) || `код ${r.code}`}`);
    // after text or a tool the same request must not be sent again: it could edit files twice
    if (r.acted) return finish(true, `${short(model)} ${r.silent ? 'замолчала на середине ответа' : 'оборвала ответ'}. Напишите «продолжай».\n${r.silent ? '' : r.error}`);
    if (queue[i + 1]) emit({ type: 'jcode_note', text: `${short(model)}: ${why.toUpperCase()} → ${short(queue[i + 1])}` });
  }
  if (run.stopped) return finish(true, 'прервано');
  run.limited = limited > 0;
  finish(true, `Бесплатные модели не ответили:\n${tried.join('\n')}`);
}

module.exports = { DEFAULT, find, models, turn, killTree };
