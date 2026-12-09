// Local actions: they run on the machine without spending any tokens.
const { spawn, execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

// JCODE_DRY: tests must never power the machine off
const POWER = { poweroff: ['poweroff', ['--no-wall'], 'Выключаю, сэр.'], reboot: ['systemctl', ['reboot'], 'Перезагружаюсь, сэр.'],
  suspend: ['systemctl', ['suspend'], 'Ухожу в сон.'], logout: ['qdbus6', ['org.kde.Shutdown', '/Shutdown', 'logout'], 'Завершаю сеанс.'] };
const exec = (file, args) => new Promise((resolve) => execFile(file, args, { timeout: 15000 }, (e, out) => resolve(e ? null : out)));
const launch = (file, args) => spawn(file, args, { detached: true, stdio: 'ignore', cwd: os.homedir() }).on('error', () => {}).unref();

const SITES = { 'ютуб': 'https://youtube.com', 'youtube': 'https://youtube.com', 'гитхаб': 'https://github.com', 'github': 'https://github.com',
  'гугл': 'https://google.com', 'google': 'https://google.com', 'почту': 'https://mail.google.com', 'твич': 'https://twitch.tv' };
const ALIASES = { 'телеграм': 'telegram', 'телегу': 'telegram', 'дискорд': 'discord', 'стим': 'steam', 'терминал': 'konsole', 'консоль': 'konsole',
  'файлы': 'dolphin', 'проводник': 'dolphin', 'настройки': 'system settings', 'калькулятор': 'kcalc', 'лаунчер гидра': 'hydra', 'гидру': 'hydra',
  'код': 'code', 'файрфокс': 'firefox', 'хром': 'chrome', 'спотифай': 'spotify', 'обс': 'obs' };

function apps() {
  const dirs = [path.join(os.homedir(), '.local/share/applications'), '/usr/share/applications',
    '/var/lib/flatpak/exports/share/applications', path.join(os.homedir(), '.local/share/flatpak/exports/share/applications')];
  const out = [];
  for (const dir of dirs) {
    let files;
    try { files = fs.readdirSync(dir); } catch { continue; }
    for (const f of files) {
      if (!f.endsWith('.desktop')) continue;
      let text;
      try { text = fs.readFileSync(path.join(dir, f), 'utf8').split(/\n\[(?!Desktop Entry)/)[0]; } catch { continue; }
      if (/^(NoDisplay|Hidden)=true/m.test(text)) continue;
      const names = [...text.matchAll(/^Name(?:\[ru\])?=(.+)$/gm)].map((m) => m[1].toLowerCase().replace(/ё/g, 'е'));
      out.push({ id: f.slice(0, -8), names });
    }
  }
  return out;
}

function findApp(query) {
  const q = ALIASES[query] || query;
  const list = apps();
  return list.find((a) => a.names.includes(q) || a.id.toLowerCase() === q)
    || (q.length > 2 && list.find((a) => a.names.some((n) => n.startsWith(q + ' ')) || a.id.toLowerCase().split('.').pop().startsWith(q)));
}

async function media(method) {
  const names = ((await exec('qdbus6', [])) || '').split('\n').map((s) => s.trim()).filter((s) => s.startsWith('org.mpris.MediaPlayer2.'));
  if (!names.length) return 'Плеер не найден, сэр.';
  await exec('qdbus6', [names[0], '/org/mpris/MediaPlayer2', `org.mpris.MediaPlayer2.Player.${method}`]);
  return 'Готово.';
}

const SINK = '@DEFAULT_AUDIO_SINK@';
// Returns the line to show, or null when the request is not something this machine can do (it then goes to Claude).
async function run(action, arg) {
  const ok = async (p, text) => ((await p) === null ? 'Не получилось, сэр.' : text);
  if (action === 'power') {
    if (!Object.hasOwn(POWER, arg)) return null;
    const [file, args, text] = POWER[arg];
    if (process.env.JCODE_DRY) return `[проверка] ${file} ${args.join(' ')}`;
    return ok(exec(file, args), text);
  }
  switch (action) {
    case 'volume': return ok(exec('wpctl', ['set-volume', '-l', '1.0', SINK, arg > 0 ? `${arg}%+` : `${-arg}%-`]), arg > 0 ? 'Сделал громче.' : 'Сделал тише.');
    case 'volumeSet': return ok(exec('wpctl', ['set-volume', '-l', '1.0', SINK, `${Math.min(100, Math.max(0, Number(arg) || 0))}%`]), `Громкость ${Number(arg)}%.`);
    case 'mute': return ok(exec('wpctl', ['set-mute', SINK, arg ? '1' : '0']), arg ? 'Звук выключен.' : 'Звук включён.');
    case 'screenshot': {
      const file = path.join(os.homedir(), `Pictures/jarvis-${new Date().toISOString().slice(0, 19).replace(/\D/g, '')}.png`);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      return ok(exec('spectacle', ['-b', '-n', '-f', '-o', file]), `Снимок сохранён: ${file}`);
    }
    case 'lock': return ok(exec('loginctl', ['lock-session']), 'Блокирую.');
    case 'media': return media(['PlayPause', 'Next', 'Previous'].includes(arg) ? arg : 'PlayPause');
    case 'search': launch('xdg-open', [`https://www.google.com/search?q=${encodeURIComponent(arg)}`]); return 'Ищу.';
    case 'open': {
      const q = String(arg).trim();
      if (SITES[q]) { launch('xdg-open', [SITES[q]]); return 'Открываю.'; }
      if (q === 'браузер') { launch('xdg-open', ['https://google.com']); return 'Открываю браузер.'; }
      const app = findApp(q);
      if (!app) return null;
      launch('gtk-launch', [app.id]);
      return `Запускаю: ${app.id}`;
    }
    default: return null;
  }
}

// a user-defined command: {type: 'open' | 'shell', value}
async function custom({ type, value }) {
  if (type === 'shell') { launch('sh', ['-c', value]); return 'Выполняю.'; }
  if (/^(https?:\/\/|\/|~\/)/.test(value)) { launch('xdg-open', [value.replace(/^~/, os.homedir())]); return 'Открываю.'; }
  return (await run('open', value.toLowerCase())) || `Не нашёл «${value}».`;
}

module.exports = { run, custom, findApp };
