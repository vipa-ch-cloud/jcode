// Local actions on the phone. Returning null hands the request over to Claude.
const { spawn, execFile } = require('child_process');
const os = require('os');

const POWER = { poweroff: ['reboot -p', 'Выключаю телефон, сэр.'], reboot: ['reboot', 'Перезагружаюсь, сэр.'] };
const su = (command) => new Promise((resolve) => execFile('su', ['-c', command], { timeout: 15000 }, (e) => resolve(!e)));

async function run(action, arg) {
  if (action !== 'power') return null;
  if (!Object.hasOwn(POWER, arg)) return 'На телефоне это не поддерживается, сэр.';
  const [command, text] = POWER[arg];
  if (process.env.JCODE_DRY) return `[проверка] su -c ${command}`;
  return (await su(command)) ? text : 'Нужен root: разрешите его для Termux в Magisk или KernelSU.';
}

async function custom({ type, value }) {
  const [file, args] = type === 'shell' ? ['sh', ['-c', value]] : ['termux-open', [value]];
  spawn(file, args, { detached: true, stdio: 'ignore', cwd: os.homedir() }).on('error', () => {}).unref();
  return 'Выполняю.';
}

module.exports = { run, custom, findApp: () => null };
