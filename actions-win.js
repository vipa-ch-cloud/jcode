// Windows counterpart of actions.js. Returning null hands the request over to Claude.
const { spawn, execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const exec = (file, args) => new Promise((resolve) => execFile(file, args, { timeout: 15000, windowsHide: true }, (e, out) => resolve(e ? null : out)));
const launch = (file, args) => spawn(file, args, { detached: true, stdio: 'ignore', cwd: os.homedir(), windowsHide: true }).on('error', () => {}).unref();
const powershell = (script) => exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script]);

const POWER = {
  poweroff: ['shutdown.exe', ['/s', '/t', '0'], 'Выключаю, сэр.'], reboot: ['shutdown.exe', ['/r', '/t', '0'], 'Перезагружаюсь, сэр.'],
  suspend: ['rundll32.exe', ['powrprof.dll,SetSuspendState', '0,1,0'], 'Ухожу в сон.'], logout: ['shutdown.exe', ['/l'], 'Завершаю сеанс.'],
};
// virtual media keys: the system handles them the same way as the ones on a keyboard
const key = (code, times = 1) => powershell(`$k = New-Object -ComObject WScript.Shell; 1..${times} | ForEach-Object { $k.SendKeys([string][char]${code}) }`);

const SITES = { 'ютуб': 'https://youtube.com', 'youtube': 'https://youtube.com', 'гитхаб': 'https://github.com', 'github': 'https://github.com',
  'гугл': 'https://google.com', 'google': 'https://google.com', 'почту': 'https://mail.google.com', 'твич': 'https://twitch.tv', 'браузер': 'https://google.com' };
const ALIASES = { 'телеграм': 'telegram', 'телегу': 'telegram', 'дискорд': 'discord', 'стим': 'steam', 'терминал': 'terminal', 'консоль': 'command prompt',
  'калькулятор': 'calculator', 'код': 'visual studio code', 'файрфокс': 'firefox', 'хром': 'google chrome', 'спотифай': 'spotify', 'гидру': 'hydra' };

function findApp(query) {
  const q = ALIASES[query] || query;
  const found = [];
  for (const root of [process.env.APPDATA, process.env.ProgramData].filter(Boolean)) {
    const dir = path.join(root, 'Microsoft', 'Windows', 'Start Menu', 'Programs');
    let files = [];
    try { files = fs.readdirSync(dir, { recursive: true }).map(String); } catch {}
    for (const f of files) if (/\.(lnk|url)$/i.test(f)) found.push({ id: path.basename(f).replace(/\.\w+$/, ''), file: path.join(dir, f) });
  }
  return found.find((a) => a.id.toLowerCase() === q) || (q.length > 2 && found.find((a) => a.id.toLowerCase().startsWith(q)));
}

async function run(action, arg) {
  const ok = async (p, text) => ((await p) === null ? 'Не получилось, сэр.' : text);
  switch (action) {
    case 'power': {
      if (!Object.hasOwn(POWER, arg)) return null;
      const [file, args, text] = POWER[arg];
      if (process.env.JCODE_DRY) return `[проверка] ${file} ${args.join(' ')}`;
      return ok(exec(file, args), text);
    }
    case 'volume': return ok(key(arg > 0 ? 175 : 174, 5), arg > 0 ? 'Сделал громче.' : 'Сделал тише.'); // one press is 2%
    case 'lock': return ok(exec('rundll32.exe', ['user32.dll,LockWorkStation']), 'Блокирую.');
    case 'media': return ok(key({ Next: 176, Previous: 177 }[arg] || 179), 'Готово.');
    case 'search': launch('explorer.exe', [`https://www.google.com/search?q=${encodeURIComponent(arg)}`]); return 'Ищу.';
    case 'open': {
      const q = String(arg).trim();
      if (SITES[q]) { launch('explorer.exe', [SITES[q]]); return 'Открываю.'; }
      const app = findApp(q);
      if (!app) return null;
      launch('explorer.exe', [app.file]);
      return `Запускаю: ${app.id}`;
    }
    default: return null;
  }
}

async function custom({ type, value }) {
  if (type === 'shell') { launch('cmd.exe', ['/d', '/s', '/c', value]); return 'Выполняю.'; }
  if (/^(https?:\/\/|[a-z]:\\|~)/i.test(value)) { launch('explorer.exe', [value.replace(/^~/, os.homedir())]); return 'Открываю.'; }
  return (await run('open', value.toLowerCase())) || `Не нашёл «${value}».`;
}

module.exports = { run, custom, findApp };
