// What a model may ask of the interface: a look at the screen (only with the user's leave) and the canvas.
// A tiny command, jcode-ui, talks to a server on 127.0.0.1 with a token that lives as long as this run of JCode.
// This is courtesy, not a sandbox: a CLI with every permission could take a screenshot by other means.
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');
const WIN = process.platform === 'win32';

const TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml' };
const PATIENCE = 100e3; // the CLI's shell tool gives up after two minutes

const SH = `#!/bin/sh
send() { exec curl -sS --noproxy '*' -m 115 -H "Authorization: Bearer $JCODE_UI_TOKEN" --data-urlencode "agent=$JCODE_UI_AGENT" "$@"; }
case "$1" in
  look) send --data-urlencode "why=$2" "$JCODE_UI_URL/look" ;;
  show) send --data-urlencode "file=$(realpath -- "$2")" --data-urlencode "title=$3" "$JCODE_UI_URL/show" ;;
  *) echo 'jcode-ui look "reason" | jcode-ui show <image.svg|png|jpg> "title"'; exit 2 ;;
esac
`;
const CMD = `@echo off
set "SEND=curl.exe -sS --noproxy * -m 115 -H "Authorization: Bearer %JCODE_UI_TOKEN%" --data-urlencode "agent=%JCODE_UI_AGENT%""
if "%~1"=="look" %SEND% --data-urlencode "why=%~2" "%JCODE_UI_URL%/look" & exit /b
if "%~1"=="show" %SEND% --data-urlencode "file=%~f2" --data-urlencode "title=%~3" "%JCODE_UI_URL%/show" & exit /b
echo jcode-ui look "reason" ^| jcode-ui show image.svg "title"
`;

// capture: () => Promise<Buffer>, null where the screen cannot be taken; send: a message to the interface
module.exports = ({ dir, capture, send, enabled }) => {
  const token = crypto.randomBytes(24).toString('hex');
  const command = path.join(dir, 'bin', WIN ? 'jcode-ui.cmd' : 'jcode-ui');
  const shots = path.join(dir, 'shots');
  const asking = new Map(), allowed = new Set(); // question id -> answer; agents allowed for their session
  let url = '', seq = 0;

  const wipe = () => fs.rmSync(shots, { recursive: true, force: true });

  async function look(agent, why) {
    if (!capture) return 'Снимок экрана на этом устройстве недоступен.';
    if (!enabled()) return 'Пользователь выключил просмотр экрана. Не повторяй запрос.';
    if (!allowed.has(agent)) {
      const id = ++seq;
      const answer = await new Promise((resolve) => {
        const timer = setTimeout(() => resolve('timeout'), PATIENCE);
        asking.set(id, (v) => { clearTimeout(timer); resolve(v); });
        send({ type: 'jcode_look', id, agent, why: why.slice(0, 300) });
      });
      asking.delete(id);
      send({ type: 'jcode_look_done', id, agent });
      if (answer === 'timeout') return 'Пользователь не ответил. Продолжай без снимка.';
      if (answer !== 'yes' && answer !== 'session') return 'Пользователь отказал в просмотре экрана. Не повторяй запрос.';
      if (!enabled()) return 'Пользователь выключил просмотр экрана.';
      if (answer === 'session') allowed.add(agent);
    }
    const png = await capture();
    fs.mkdirSync(shots, { recursive: true, mode: 0o700 });
    for (const old of fs.readdirSync(shots).sort().slice(0, -4)) fs.rmSync(path.join(shots, old), { force: true });
    const file = path.join(shots, `screen-${Date.now()}.png`);
    fs.writeFileSync(file, png, { mode: 0o600 });
    send({ type: 'jcode_note', agent, text: allowed.has(agent) ? '👁 СНИМОК ЭКРАНА (РАЗРЕШЕНО НА СЕССИЮ)' : '👁 СНИМОК ЭКРАНА' });
    return `Снимок: ${file}\nОткрой этот файл инструментом Read.`;
  }

  function show(agent, file, title) {
    const type = TYPES[path.extname(file).slice(1).toLowerCase()];
    if (!type) return 'На холст выводятся только svg, png, jpg, gif, webp.';
    let data;
    try {
      if (fs.statSync(file).size > 8e6) return 'Файл больше 8 МБ.';
      data = fs.readFileSync(file, 'base64');
    } catch (e) { return `Не читается: ${e.message}`; }
    // the interface puts it into an <img>, where an SVG cannot run scripts or load anything
    send({ type: 'jcode_canvas', agent, title: (title || path.basename(file)).slice(0, 120), src: `data:${type};base64,${data}` });
    return 'Показано на холсте.';
  }

  const server = http.createServer((req, res) => {
    const end = (code, text) => { res.writeHead(code, { 'content-type': 'text/plain; charset=utf-8' }); res.end(`${text}\n`); };
    const given = Buffer.from(req.headers.authorization || ''), want = Buffer.from(`Bearer ${token}`);
    if (req.method !== 'POST' || given.length !== want.length || !crypto.timingSafeEqual(given, want)) return end(403, 'нет');
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (c) => { body += c; if (body.length > 20000) req.destroy(); });
    req.on('end', async () => {
      const q = new URLSearchParams(body), agent = Number(q.get('agent'));
      try {
        if (req.url === '/look') return end(200, await look(agent, q.get('why') || ''));
        if (req.url === '/show') return end(200, show(agent, q.get('file') || '', q.get('title')));
        end(404, 'нет такой команды');
      } catch (e) { end(500, `Ошибка: ${e.message}`); }
    });
  });

  return {
    start() {
      wipe();
      fs.mkdirSync(path.dirname(command), { recursive: true });
      fs.writeFileSync(command, WIN ? CMD : SH, { mode: 0o700 });
      server.on('error', (e) => console.error('jcode-ui:', e.message));
      server.listen(0, '127.0.0.1', () => { url = `http://127.0.0.1:${server.address().port}`; });
    },
    env: (agent) => ({ JCODE_UI_URL: url, JCODE_UI_TOKEN: token, JCODE_UI_AGENT: String(agent) }),
    // what the model is told, appended to its instructions
    hint() {
      const run = `"${command}"`;
      const canvas = `To show the user a picture, chart or diagram, write an SVG or PNG file and run ${run} show <file> "title": it appears on the canvas next to the chat.`;
      if (!capture || !enabled()) return canvas;
      return `${canvas} When you need to see the screen (to check a UI, a window, a game or mod you built, an error dialog), run ${run} look "why you need it" `
        + 'with the shell tool, then open the printed PNG with the Read tool. The user is asked first; never insist after a refusal and do not take screenshots by other means.';
    },
    answer(id, value) { asking.get(id)?.(value); },
    forget(agent) { if (agent === undefined) allowed.clear(); else allowed.delete(agent); },
    stop() { server.close(); wipe(); },
  };
};
