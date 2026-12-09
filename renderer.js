const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
const agents = new Map(); // id -> per-chat state
let cur = null;

const esc = (s) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const inline = (s) => esc(s).split(/(`[^`]+`)/).map((p) => p.startsWith('`') && p.length > 2 ? `<code>${p.slice(1, -1)}</code>`
  : p.replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2">$1</a>')).join('');

function markdown(src) {
  return src.split(/^```.*$/m).map((part, i) => {
    if (i % 2) return `<pre><code>${esc(part.replace(/^\n|\n$/g, ''))}</code></pre>`;
    return part.split(/\n{2,}/).map((block) => {
      let html = '', list = '', rows = '', para = [];
      const flush = () => {
        if (para.length) html += `<p>${para.join('<br>')}</p>`;
        if (list) html += `<ul>${list}</ul>`;
        if (rows) html += `<table>${rows}</table>`;
        para = []; list = ''; rows = '';
      };
      for (const line of block.split('\n')) {
        if (!line.trim()) continue;
        let m;
        if ((m = line.match(/^#{1,6}\s+(.*)/))) { flush(); html += `<h3>${inline(m[1])}</h3>`; }
        else if ((m = line.match(/^\s*(?:[-*]|\d+\.)\s+(.*)/))) { if (para.length || rows) flush(); list += `<li>${inline(m[1])}</li>`; }
        else if (/^\s*\|.*\|\s*$/.test(line)) {
          if (para.length || list) flush();
          if (!/^[\s|:-]+$/.test(line)) rows += `<tr>${line.trim().slice(1, -1).split('|').map((c) => `<td>${inline(c.trim())}</td>`).join('')}</tr>`;
        } else { if (list || rows) flush(); para.push(inline(line)); }
      }
      flush();
      return html;
    }).join('');
  }).join('');
}

const atEnd = (log) => log.scrollHeight - log.scrollTop - log.clientHeight < 80;
function append(a, node) {
  const stick = atEnd(a.log);
  a.log.append(node);
  if (stick) a.log.scrollTop = a.log.scrollHeight;
  return node;
}
const follow = (a, change) => {
  const stick = atEnd(a.log);
  change();
  if (stick) a.log.scrollTop = a.log.scrollHeight;
};
const note = (text, a = cur) => append(a, el('div', 'note', text));

const jobs = (a) => [...a.subs.values()].filter((s) => s.running).length;
// side card and status line mirror the active agent
function paintAgent() {
  const a = cur;
  document.body.classList.toggle('busy', a.busy);
  paintSend();
  $('status').textContent = document.body.classList.contains('listening') ? 'СЛУШАЮ'
    : a.status || (a.busy ? 'ОБРАБОТКА' : jobs(a) ? `СУБАГЕНТЫ В ФОНЕ: ${jobs(a)}` : 'СИСТЕМА ГОТОВА');
  $('ctx').textContent = a.ctx;
  $('out').textContent = a.out;
  $('tools').textContent = a.toolCount;
  $('cost').textContent = a.cost;
  paintWorking();
}

// while busy the button stops the turn, unless there is something to add to it
const paintSend = () => { $('send').textContent = cur?.busy && !$('input').value.trim() ? '■' : '➤'; };

// what is going on and for how long, with a way out; shown while the agent works
function paintWorking() {
  const a = cur, box = $('working');
  box.classList.toggle('hidden', !a?.busy);
  if (!a?.busy) return;
  const s = Math.round((Date.now() - (a.since || Date.now())) / 1000);
  $('workText').textContent = `${a.status || 'ОБРАБОТКА'}${a.using ? ' · ' + a.using : ''} · ${s < 60 ? s + ' с' : `${Math.floor(s / 60)} мин ${s % 60} с`}`;
}
setInterval(paintWorking, 1000);

function setBusy(a, on, label) {
  const changed = a.busy !== on;
  if (changed) { a.since = Date.now(); a.using = ''; }
  a.busy = on;
  a.status = label || '';
  if (a === cur) paintAgent();
  if (changed) renderTabs();
}

const AGENT_TOOLS = ['Agent', 'Task'];
function toolCard(a, block, parent) {
  const job = parent && a.subs.get(parent);
  const isAgent = AGENT_TOOLS.includes(block.name);
  const d = el('details', isAgent ? 'tool agent' : parent && !job ? 'tool sub' : 'tool');
  const input = block.input || {};
  const head = el('summary');
  const about = el('span', '', input.description || input.file_path || input.command || input.pattern || input.query || input.url || '');
  head.append(el('i'), el('b', '', isAgent ? 'СУБАГЕНТ' : block.name), about);
  d.append(head);
  const pre = el('pre');
  if (block.name === 'Edit') {
    pre.append(el('div', 'del', '- ' + String(input.old_string).replace(/\n/g, '\n- ')), el('div', 'add', '+ ' + String(input.new_string).replace(/\n/g, '\n+ ')));
    d.open = true;
  } else pre.textContent = (isAgent && input.prompt) || input.command || input.content || JSON.stringify(input, null, 2);
  d.append(pre);
  a.toolCount++;
  if (isAgent) {
    const body = el('div', 'inner');
    d.append(body);
    a.subs.set(block.id, { node: d, body, about, title: about.textContent, running: false });
  } else a.cards.set(block.id, d);
  if (job) follow(a, () => job.body.append(d)); else append(a, d);
}
// the CLI reports every subagent's life: started, progress, finished
function task(a, m) {
  const job = a.subs.get(m.tool_use_id);
  if (!job) return;
  if (m.subtype === 'task_started') job.running = true;
  else if (m.subtype === 'task_progress') job.about.textContent = `${job.title} · ${m.description || ''}`;
  else if (m.subtype === 'task_notification') {
    job.running = false;
    job.about.textContent = job.title;
    job.node.classList.add(m.status === 'completed' ? 'ok' : 'fail');
  } else return;
  if (a === cur) paintAgent();
  renderTabs();
}
function dropJobs(a, cls = 'stopped') {
  a.subs.forEach((j) => { if (j.running) { j.running = false; j.node.classList.add(cls); } });
}

const resultText = (c) => typeof c === 'string' ? c : (c || []).map((x) => x.text || `[${x.type}]`).join('\n');
const settleCards = (a) => { a.cards.forEach((c) => c.classList.add('stopped')); a.cards.clear(); };

const MONTHS = { Jan: 'янв', Feb: 'фев', Mar: 'мар', Apr: 'апр', May: 'мая', Jun: 'июн', Jul: 'июл', Aug: 'авг', Sep: 'сен', Oct: 'окт', Nov: 'ноя', Dec: 'дек' };
const hhmm = (ms) => new Date(ms).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
// "Dec 1, 7:30pm" (from /usage) or epoch seconds (from rate_limit_event) -> "1 дек 19:30"
function when(v) {
  if (typeof v === 'number') {
    const d = new Date(v * 1000);
    return `${d.getDate()} ${Object.values(MONTHS)[d.getMonth()]} ${hhmm(d)}`;
  }
  const m = v.match(/^(\w{3}) (\d+),? (?:at )?(\d+)(?::(\d+))?\s*(am|pm)/i);
  return m ? `${m[2]} ${MONTHS[m[1]] || m[1]} ${m[3] % 12 + (m[5].toLowerCase() === 'pm' ? 12 : 0)}:${m[4] || '00'}` : v;
}

function gauge(n, w) {
  if (!w) return;
  const pct = Math.round(w.utilization * 100);
  const color = pct >= 85 ? 'var(--bad)' : pct >= 60 ? 'var(--warn)' : 'var(--c)';
  $('g' + n).style.strokeDasharray = `${Math.min(pct, 100)} 100`;
  $('g' + n).style.stroke = color;
  $('t' + n).textContent = pct + '%';
  const reset = w.resetsAt || w.resets;
  if (reset) $('r' + n).textContent = `${n === 5 ? '5ч' : 'неделя'}: сброс ${when(reset)}`;
}

function limits(m) {
  if (m.usage) { gauge(5, m.usage.five); gauge(7, m.usage.week); }
  $('checked').textContent = m.failed ? 'лимиты недоступны — нажмите на шкалы' : 'обновлено в ' + hhmm(m.usage.at);
}

function draw() {
  const history = cur ? cur.history : [];
  const c = $('graph'), g = c.getContext('2d'), max = Math.max(...history, 1), w = c.width / 24;
  g.clearRect(0, 0, c.width, c.height);
  g.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--c');
  history.slice(-24).forEach((v, i) => {
    const h = Math.max(3, (v / max) * c.height);
    g.fillRect(i * w + 2, c.height - h, w - 4, h);
  });
}

let slash = JSON.parse(localStorage.getItem('slash') || '[]'), ownSlash = [];

jcode.onCli((m) => {
  if (m.type === 'jcode_usage') return limits(m);
  if (m.type === 'jcode_pull') return pullProgress(m);
  if (m.type === 'jcode_veil') return void document.body.classList.toggle('veil', m.on);
  if (m.type === 'rate_limit_event') {
    const w = m.rate_limit_info.unifiedWindows || {};
    gauge(5, w.five_hour);
    return gauge(7, w.seven_day);
  }
  const a = agents.get(m.agent);
  if (!a) return;
  const parent = m.parent_tool_use_id, sub = !!parent;
  if (m.type === 'system' && m.subtype?.startsWith('task_')) return task(a, m);
  if (m.type === 'jcode_wait') { a.using = m.model; a.since = Date.now(); setBusy(a, true, 'ЖДУ ОТВЕТА'); return; }
  if (m.type === 'jcode_note') return void note(m.text, a);
  if (m.type === 'jcode_limit') return limitCard(a, m);
  if (m.type === 'jcode_look') return lookCard(a, m);
  if (m.type === 'jcode_look_done') return void a.log.querySelector(`.confirm[data-look="${m.id}"]`)?.remove();
  if (m.type === 'jcode_canvas') return paintCanvas(m);
  if (m.type === 'system' && m.subtype === 'init') {
    a.sessionId = m.session_id;
    if (m.slash_commands) localStorage.setItem('slash', JSON.stringify(slash = m.slash_commands));
  } else if (m.type === 'stream_event' && !sub) {
    const e = m.event;
    if (e.type === 'message_start') {
      a.streamed.add(e.message.id);
      const u = e.message.usage;
      a.ctx = ((u.input_tokens + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0)) / 1000).toFixed(1) + 'k';
      setBusy(a, true);
    } else if (e.type === 'content_block_start' && e.content_block.type === 'text') {
      a.live = { node: append(a, el('div', 'bot')), text: '', said: 0 };
      setBusy(a, true, 'ОТВЕЧАЮ');
    } else if (e.type === 'content_block_start' && e.content_block.type === 'thinking') setBusy(a, true, 'АНАЛИЗ');
    else if (e.type === 'content_block_delta' && e.delta.type === 'text_delta' && a.live) {
      const live = a.live;
      live.text += e.delta.text;
      follow(a, () => { live.node.innerHTML = markdown(live.text); });
      narrate(a, live);
    } else if (e.type === 'content_block_stop') {
      if (a.live) narrate(a, a.live, true);
      a.live = null;
    }
    else if (e.type === 'message_delta' && e.usage) {
      a.turnOut += e.usage.output_tokens;
      a.out += e.usage.output_tokens;
      if (a === cur) paintAgent();
    }
  } else if (m.type === 'assistant') {
    for (const b of m.message.content) {
      if (b.type === 'tool_use') { toolCard(a, b, parent); if (!sub) setBusy(a, true, b.name.toUpperCase()); }
      else if (b.type === 'text' && a.subs.has(parent)) follow(a, () => a.subs.get(parent).body.append(Object.assign(el('div', 'bot'), { innerHTML: markdown(b.text) })));
      else if (b.type === 'text' && !sub && !a.streamed.has(m.message.id)) {
        append(a, el('div', 'bot')).innerHTML = markdown(b.text);
        narrate(a, { text: b.text, said: 0 }, true);
      }
    }
  } else if (m.type === 'user' && Array.isArray(m.message.content)) {
    for (const b of m.message.content) {
      if (b.type !== 'tool_result') continue;
      const job = a.subs.get(b.tool_use_id);
      // a background launch answers at once; the block is settled by its task notification instead
      if (job && !job.running) {
        job.node.classList.add(b.is_error ? 'fail' : 'ok');
        follow(a, () => job.body.append(el('pre', '', resultText(b.content).slice(0, 4000))));
      }
      const card = a.cards.get(b.tool_use_id);
      if (!card) continue;
      card.classList.add(b.is_error ? 'fail' : 'ok');
      follow(a, () => card.append(el('pre', '', resultText(b.content).slice(0, 4000))));
      a.cards.delete(b.tool_use_id);
    }
  } else if (m.type === 'result') {
    if (m.total_cost_usd != null) a.cost = '$' + m.total_cost_usd.toFixed(2);
    if (a.turnOut) { a.history.push(a.turnOut); a.turnOut = 0; }
    if (m.is_error) {
      const why = m.result || (m.errors || []).join('\n') || m.subtype;
      // a user interrupt comes back as an error with an internal diagnostic
      append(a, a.stopped ? el('div', 'note', 'ПРЕРВАНО') : el('div', 'error', why));
    }
    a.live = null;
    settleCards(a);
    setBusy(a, false);
    if (a !== cur) {
      a.unread = true;
      renderTabs();
      if (!a.stopped) say(`Агент ${position(a)} закончил, сэр.`);
    } else if (!m.is_error && m.result && !a.read) say(speakable(m.result)); // nothing was read on the way
    a.read = 0;
    a.stopped = false;
    if (a === cur) { paintAgent(); draw(); loadSessions(); }
  } else if (m.type === 'jcode_exit') {
    append(a, el('div', 'error', m.text));
    settleCards(a);
    dropJobs(a, 'fail');
    setBusy(a, false, 'СВЯЗЬ ПОТЕРЯНА');
  }
});

let files = [];
const name = (p) => p.split(/[\\/]/).pop();
function renderFiles() {
  $('files').replaceChildren(...files.map((p) => {
    const b = el('button', '', name(p) + '  ✕');
    b.title = p;
    b.onclick = () => { files = files.filter((x) => x !== p); renderFiles(); };
    return b;
  }));
}
const attach = (paths) => { files = [...new Set([...files, ...paths.filter(Boolean)])]; renderFiles(); };

const stop = (a = cur) => { if (!a.busy) return; a.stopped = true; jcode.interrupt(a.id); };
const say = (text) => { if (voice.tts && text) jcode.voice({ cmd: 'say', text }); };

function reply(text, spoken) {
  append(cur, el('div', 'bot local', text));
  cur.log.scrollTop = cur.log.scrollHeight;
  if (spoken) say(text.replace(/:.*\/.*$/, ''));
}
let pending = null; // the last unanswered confirmation, so that «да» and «нет» can be said aloud
const waiting = () => pending && pending.box.isConnected && Date.now() - pending.at < 60000 && pending;
// strict: a stray «да» (dictation likes to invent short words) is not enough
function confirmCard(text, yes, strict = false) {
  const box = el('div', 'confirm');
  const ok = el('button', 'yes', 'Да'), no = el('button', '', 'Нет');
  ok.onclick = () => { box.remove(); yes(); };
  no.onclick = () => box.remove();
  pending = { box, ok, no, strict, at: Date.now() };
  box.append(el('span', '', text), ok, no);
  append(cur, box);
  cur.log.scrollTop = cur.log.scrollHeight;
}

const normalize = (t) => t.toLowerCase().replace(/ё/g, 'е').replace(/[.,!?;:"«»()—…]+/g, ' ')
  .split(/\s+/).filter((w) => w && !['джарвис', 'jarvis', 'пожалуйста', 'сэр'].includes(w)).join(' ');

const NUMBERS = { один: 1, первый: 1, два: 2, второй: 2, три: 3, третий: 3, четыре: 4, четвертый: 4, пять: 5, пятый: 5 };
const THEMES = { капучино: 'cappuccino', арк: 'arc', arc: 'arc', марк: 'mark', mark: 'mark', матрица: 'matrix', матрицу: 'matrix' };
const local = (name, arg) => async () => jcode.action(name, arg);
// what a voice assistant on the phone is asked; the phone does these itself, no tokens spent
const seconds = (t) => {
  const m = t.match(/(\d+|полчаса|час|минуту|секунду)\s*(секунд\w*|минут\w*|час\w*)?/);
  if (!m) return 0;
  if (m[1] === 'полчаса') return 1800;
  const n = /^\d+$/.test(m[1]) ? +m[1] : 1, unit = m[2] || (/^(?:час|минуту|секунду)$/.test(m[1]) ? m[1] : 'минут');
  return n * (/^сек/.test(unit) ? 1 : /^час/.test(unit) ? 3600 : 60);
};
const PHONE = [
  ['таймер на 5 минут', /^(?:поставь |запусти |заведи )?таймер(?: на)? (.+)$/, async (m) => { const s = seconds(m[1]); return s ? jcode.action('timer', s) : 'На сколько, сэр?'; }],
  ['будильник на 7:30', /^(?:разбуди меня |поставь будильник |заведи будильник |будильник )(?:на |в )?(\d{1,2})(?:[: ](\d{2}))?(?: ?(утра|вечера|часов|часа))?$/, (m) => {
    let h = +m[1]; if (m[3] === 'вечера' && h < 12) h += 12;
    return h > 23 ? 'Не понял время, сэр.' : jcode.action('alarm', `${h}:${m[2] || '00'}`);
  }],
  ['включи фонарик', /^(включи|выключи|погаси|зажги) (?:фонарик|фонарь)$/, (m) => jcode.action('torch', /^(?:включи|зажги)$/.test(m[1]) ? '1' : '0')],
  ['маршрут до <место>', /^(?:проложи маршрут|маршрут|навигация|поехали|построй маршрут) (?:до|к|в|на) (.+)$/, (m) => jcode.action('navigate', m[1])],
  ['что за песня', /^(?:что (?:за )?(?:песня|музыка|трек)(?: сейчас)?(?: играет)?|что играет|определи (?:песню|трек|музыку)|найди песню|распознай (?:песню|музыку|трек)|угадай песню)$/, () => jcode.action('song')],
  ['позвони <номер>', /^(?:позвони|набери)(?: на номер| по номеру)? (\+?[\d ()-]{5,})$/, (m) => jcode.action('call', m[1])],
  ['сделай фото', /^(?:сделай фото|сфоткай|открой камеру|включи камеру)$/, () => jcode.action('camera')],
];
// never without a confirmation, typed or spoken
const power = (what, question) => (_, spoken) => {
  const strict = what === 'poweroff' || what === 'reboot';
  confirmCard(question, async () => reply(await jcode.action('power', what), spoken), strict);
  if (spoken) say(`${question} Скажите «${strict ? 'подтверждаю' : 'да'}» или «нет».`);
  return '';
};
// in the phone app «телефон» is the machine itself
const PC = `(?: (?:компьютер|комп|пк|ноутбук|ноут|систему${window.JNative ? '|телефон|смартфон' : ''}))`;
// Russian phrasings plus the ways dictation spells the English words
const POWER = [
  ['выключи компьютер / poweroff', `(?:выключи(?:ть)?|выруби|отключи(?:ть)?)${PC}|выключение|заверши работу|завершение работы|power(?: it)?[ -]?off|(?:павер|повер|паре|парер|паве)нов|shut[ -]?down|(?:пауэр|павер|повер|пове|поуэр) ?офф?|шатдаун|шат даун`, 'poweroff', 'Выключить компьютер?'],
  ['перезагрузи компьютер / reboot', `(?:перезагрузи(?:ть)?|ребутни)${PC}?|перезагрузись|перезагрузка|reboot|restart|ре ?бут|ри ?бут|рестарт`, 'reboot', 'Перезагрузить компьютер?'],
  ['спящий режим / sleep', `усыпи${PC}|спящий режим|режим сна|уйди в сон|suspend|sleep|саспенд|слип`, 'suspend', 'Отправить в сон?'],
  ['выйди из системы / logout', 'выйди из системы|выход из системы|заверши сеанс|log[ -]?out|лог ?аут', 'logout', 'Завершить сеанс?'],
].map(([about, words, what, question]) => [about, new RegExp(`^(?:${words})$`), power(what, question)]);
// [description, pattern for the whole phrase, handler(match, spoken) -> reply | '' | null (not ours)]
const BUILTINS = [
  ...POWER,
  [null, /^(да|подтверждаю|выполняй|да выключай|да перезагружай)$/, (m) => {
    const p = waiting();
    if (!p) return null;
    if (p.strict && m[1] === 'да') return 'Для этого скажите «подтверждаю», сэр.';
    p.ok.click();
    return '';
  }],
  [null, /^нет$/, () => { const p = waiting(); if (!p) return null; p.no.click(); return ''; }],
  ['параллельно <задача>', /^(?:параллельно|в фоне) (.+)$/, async (m) => { await parallel(m[1]); return 'Запустил параллельного агента.'; }],
  ['субагент <задача>', /^(?:(?:запусти|вызови) )?субагента? (.+)$/, (m) => { delegate(m[1]); return ''; }],
  ...(window.JNative ? PHONE : []),
  ['громче / тише', /^(?:сделай )?(по)?(громче|тише)$/, (m) => jcode.action('volume', m[2] === 'громче' ? 10 : -10)],
  ['громкость 40', /^(?:поставь )?громкость (?:на )?(\d{1,3}) ?(?:%|процентов|процента)?$/, (m) => jcode.action('volumeSet', +m[1])],
  ['выключи звук / включи звук', /^(?:(выключи|отключи)|(включи|верни)) звук$/, (m) => jcode.action('mute', !!m[1])],
  ['скриншот', /^(?:сделай )?(?:скриншот|снимок экрана)$/, local('screenshot')],
  ['заблокируй экран', /^заблокируй (?:экран|компьютер|комп)$/, local('lock')],
  ['пауза / следующий трек', /^(?:пауза|поставь на паузу|продолжи музыку)$/, local('media', 'PlayPause')],
  [null, /^следующ(?:ий|ая) (?:трек|песня)$/, local('media', 'Next')],
  [null, /^предыдущ(?:ий|ая) (?:трек|песня)$/, local('media', 'Previous')],
  ['открой <программа или сайт>', /^(?:открой|открыть|открывай|запусти|запустить) (.+)$/, (m) => jcode.action('open', m[1])],
  ['загугли <запрос>', /^(?:загугли|найди в интернете|найди в гугле) (.+)$/, (m) => jcode.action('search', m[1])],
  ['который час', /^(?:который час|сколько времени)$/, () => `Сейчас ${hhmm(Date.now())}.`],
  ['какое сегодня число', /^какое сегодня число$/, () => new Date().toLocaleDateString('ru-RU', { weekday: 'long', day: 'numeric', month: 'long' })],
  ['новый агент', /^(?:новый агент|(?:создай|добавь|запусти)(?: нового)? агента)$/, async () => { await newAgent(); return 'Новый агент готов.'; }],
  ['агент 2 / следующий агент', /^(?:переключись на )?(?:агент|агента) (?:номер )?(\d+|[а-я]+)$/, (m) => {
    const a = [...agents.values()][(NUMBERS[m[1]] || +m[1]) - 1];
    if (!a) return 'Такого агента нет.';
    select(a);
    return '';
  }],
  [null, /^следующий агент$/, () => { const l = [...agents.values()]; select(l[(l.indexOf(cur) + 1) % l.length]); return ''; }],
  ['удали агента', /^удали(?: этого| текущего)? агента$/, () => {
    const a = cur;
    if (a.busy) { confirmCard('Агент ещё работает. Удалить?', () => removeAgent(a)); return ''; }
    removeAgent(a);
    return 'Агент удалён.';
  }],
  ['тема капучино / арк / марк / матрица', /^(?:тема|включи тему|смени тему на) (\S+)$/, (m) => { if (!THEMES[m[1]]) return null; setTheme(THEMES[m[1]]); return ''; }],
  ['выключи голос / включи голос', /^(?:(выключи|отключи)|(включи|верни)) (?:голос|озвучку)$/, (m) => { setTts(!m[1]); return m[1] ? 'Молчу.' : 'Снова говорю.'; }],
  ['спрячься', /^(?:спрячься|сверни(?:сь)?|скройся)$/, () => { jcode.window('hide'); return ''; }],
  ['стоп', /^(?:стоп|остановись|прерви|отмена)$/, () => { waiting()?.no.click(); jcode.voice({ cmd: 'hush' }); stop(); return ''; }],
  ['команды', /^(?:команды|покажи команды|помощь)$/, () => { openPanel('commands'); return ''; }],
];

let commands = [];
jcode.commands().then((l) => { commands = l; });

// true when the phrase was handled on this machine and must not go to Claude
async function tryCommand(text, spoken) {
  const phrase = normalize(text);
  if (!phrase || text.startsWith('/')) return false;
  const own = commands.find((c) => normalize(c.phrase) === phrase);
  if (own) {
    if (own.type === 'prompt') { send(own.value); return true; }
    const exec = async () => reply((await jcode.custom(own.phrase)) || 'Команда не найдена.', spoken);
    // a misheard phrase must not run a shell command on its own
    if (own.type === 'shell' && spoken) confirmCard(`Выполнить «${own.value}»?`, exec);
    else await exec();
    return true;
  }
  for (const [, pattern, run] of BUILTINS) {
    const m = phrase.match(pattern);
    if (!m) continue;
    const answer = await run(m, spoken);
    if (answer === null) return false;
    if (answer) reply(answer, spoken);
    return true;
  }
  return false;
}

// A message sent while the agent works goes straight to the CLI, which picks it up as soon as it can.
function send(text, files = [], a = cur) {
  const bubble = el('div', 'user', [text, ...files.map((p) => '📎 ' + name(p))].filter(Boolean).join('\n'));
  if (a.busy) bubble.classList.add('queued');
  append(a, bubble);
  a.log.scrollTop = a.log.scrollHeight;
  setBusy(a, true, a.busy ? a.status : '');
  jcode.voice({ cmd: 'hush' });
  jcode.prompt(a.id, text, files);
}
const delegate = (what) => send(`Запусти субагента в фоне (инструмент Agent, run_in_background: true) с задачей: ${what}`);
// a second agent takes the task while the current chat stays where it is
async function parallel(text, files = []) {
  const back = cur;
  const s = await jcode.agentNew();
  sync(s);
  jcode.agentActive(back.id);
  send(text, files, agents.get(s.active));
  renderTabs();
}

const MODELS = ['haiku', 'sonnet', 'opus', 'fable'];
// handled by the interface; everything else starting with «/» goes to Claude Code
const SLASH = {
  clear: ['новая сессия', () => openSession('')],
  new: ['новый агент', () => newAgent()],
  bg: ['<задача> — параллельный агент', (arg) => arg && parallel(arg)],
  sub: ['<задача> — субагент в фоне', (arg) => arg && delegate(arg)],
  model: ['haiku | sonnet | opus | fable', (arg) => (MODELS.includes(arg) ? setModel(arg) : note('МОДЕЛИ: ' + MODELS.join(', ')))],
  resume: ['список сессий', () => sessionsButton.open()],
  delete: ['удалить этого агента', () => removeAgent(cur)],
  stop: ['прервать ответ', () => stop()],
  limits: ['обновить лимиты', () => $('limits').click()],
  plugins: ['плагины', () => openPanel('plugins')],
  help: ['команды', () => openPanel('commands')],
  hide: ['спрятать окно', () => jcode.window('hide')],
};

async function submit(spoken = false, aside = false) {
  const text = $('input').value.trim(), attached = files;
  if (!text && !attached.length) return;
  closePanel();
  closePopup();
  hideSuggest();
  $('input').value = '';
  const slashed = text.match(/^\/(\S+)\s*([\s\S]*)$/);
  if (slashed && Object.hasOwn(SLASH, slashed[1])) await SLASH[slashed[1]][1](slashed[2].trim());
  else if (attached.length || aside || !await tryCommand(text, spoken)) {
    files = [];
    renderFiles();
    if (aside) await parallel(text, attached); else send(text, attached);
  }
  paintSend();
}

$('abort').addEventListener('click', () => stop());
$('form').addEventListener('submit', (e) => { e.preventDefault(); cur.busy && !$('input').value.trim() ? stop() : submit(); });
// Claude Code slash commands: ours, the user's, and (after the first message) everything the CLI reports
let picked = 0;
const hideSuggest = () => $('suggest').classList.add('hidden');
const suggestions = () => ($('suggest').classList.contains('hidden') ? [] : [...$('suggest').children]);
function suggest() {
  const m = $('input').value.match(/^\/(\S*)$/);
  const all = [...new Set([...Object.keys(SLASH), ...ownSlash, ...slash])];
  const found = m ? all.filter((c) => c.includes(m[1])).sort((x, y) => x.indexOf(m[1]) - y.indexOf(m[1])) : [];
  picked = 0;
  $('suggest').classList.toggle('hidden', !found.length);
  $('suggest').replaceChildren(...found.map((c, i) => {
    const b = button(i ? '' : 'active', '', () => { $('input').value = b.dataset.v; hideSuggest(); $('input').focus(); });
    b.append(el('b', '', '/' + c), el('span', '', Object.hasOwn(SLASH, c) ? SLASH[c][0] : ''));
    b.dataset.v = `/${c} `;
    return b;
  }));
}
$('input').addEventListener('input', () => { suggest(); paintSend(); });
$('input').addEventListener('keydown', (e) => {
  const list = suggestions();
  if (list.length && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
    e.preventDefault();
    list[picked].classList.remove('active');
    picked = (picked + (e.key === 'ArrowDown' ? 1 : list.length - 1)) % list.length;
    list[picked].classList.add('active');
    return list[picked].scrollIntoView({ block: 'nearest' });
  }
  const choice = list[picked];
  // Enter on a fully typed command runs it; otherwise it completes the highlighted one
  const exact = list.some((b) => b.dataset.v.trim() === $('input').value);
  if (choice && (e.key === 'Tab' || (e.key === 'Enter' && !exact))) { e.preventDefault(); return choice.click(); }
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit(false, e.ctrlKey); }
});
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (popup) return closePopup();
  if (!$('suggest').classList.contains('hidden')) return $('suggest').classList.add('hidden');
  if (!$('panel').classList.contains('hidden')) return closePanel();
  jcode.voice({ cmd: 'hush' });
  stop();
});
$('logs').addEventListener('click', (e) => { const a = e.target.closest('a'); if (a) { e.preventDefault(); jcode.open(a.href); } });
document.querySelectorAll('[data-win]').forEach((b) => b.addEventListener('click', () => jcode.window(b.dataset.win)));

$('attach').addEventListener('click', () => browse($('attach'), { start: cur.cwd, pick: (p) => attach([p]) }));
$('input').addEventListener('paste', async (e) => {
  for (const item of e.clipboardData.items) {
    if (!item.type.startsWith('image/')) continue;
    e.preventDefault();
    const blob = item.getAsFile();
    attach([await jcode.saveImage(await blob.arrayBuffer(), blob.type.split('/')[1])]);
  }
});
document.addEventListener('dragover', (e) => { e.preventDefault(); document.body.classList.add('dropping'); });
document.addEventListener('dragleave', (e) => { if (!e.relatedTarget) document.body.classList.remove('dropping'); });
document.addEventListener('drop', (e) => {
  e.preventDefault();
  document.body.classList.remove('dropping');
  attach([...e.dataTransfer.files].map((f) => jcode.filePath(f)));
});

// voice
const voice = { ready: false, tts: true, wake: true, engine: 'xtts' };
// what is worth reading aloud: no code (an unfinished block included), tables, links or markup
const prose = (src) => src.replace(/```[\s\S]*?(```|$)/g, ' ').replace(/^\s*\|.*$/gm, ' ').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
  .replace(/https?:\/\/\S+/g, ' ').replace(/[*_`#>]/g, '').replace(/\s+/g, ' ').trim();
const BUDGET = 600, REST = 'Остальное на экране, сэр.'; // characters read aloud per turn
function speakable(src) {
  const t = prose(src);
  if (t.length <= BUDGET) return t;
  const cut = t.slice(0, BUDGET);
  return `${cut.slice(0, cut.lastIndexOf('. ') + 1 || BUDGET)} ${REST}`;
}
// reads a reply sentence by sentence while it is still being written
function narrate(a, block, done) {
  if (a !== cur || a.stopped || a.read >= BUDGET) return;
  let end = block.text.length;
  if (!done) {
    const last = [...block.text.matchAll(/(?<!\d)\.(?=\s)|[!?…](?=\s)|\n/g)].pop();
    if (!last) return;
    end = last.index + 1;
  }
  const all = prose(block.text.slice(0, end)), part = all.slice(block.said).trim();
  if (!part || (!done && part.length < 12)) return;
  block.said = all.length;
  if (a.read + part.length <= BUDGET) { a.read += part.length; say(part); return; }
  say(a.read ? REST : speakable(part));
  a.read = Infinity;
}
const listening = (on) => {
  document.body.classList.toggle('listening', on);
  paintAgent();
};
function talk() {
  if (!voice.ready) return note('ГОЛОС НЕДОСТУПЕН');
  jcode.voice({ cmd: document.body.classList.contains('listening') ? 'cancel' : 'listen' });
}
jcode.onVoice((m) => {
  if (m.ev === 'ready') voice.ready = true;
  else if (m.ev === 'listening') { if (cur.busy) cur.read = Infinity; listening(true); } // do not talk over the user
  else if (m.ev === 'processing') { listening(false); if (!cur.busy) $('status').textContent = 'РАСПОЗНАЮ'; }
  else if (m.ev === 'idle') listening(false);
  else if (m.ev === 'final') {
    listening(false);
    const typed = $('input').value.trim();
    $('input').value = [typed, m.text].filter(Boolean).join(' ');
    submit(!typed);
  } else if (m.ev === 'error') { voice.ready = false; listening(false); append(cur, el('div', 'error', 'Голос: ' + m.text)); }
});
$('mic').addEventListener('click', talk);
$('reactor').addEventListener('click', talk);

const paint = () => {
  $('tts').classList.toggle('on', voice.tts);
  $('wake').classList.toggle('on', voice.wake);
  $('stable').classList.toggle('on', voice.engine === 'piper');
};
function setTts(on) {
  voice.tts = on;
  if (!on) jcode.voice({ cmd: 'hush' });
  jcode.prefs({ tts: on });
  paint();
}
function setTheme(value) {
  document.documentElement.dataset.theme = $('theme').value = value;
  jcode.prefs({ theme: value });
  draw();
}
$('tts').addEventListener('click', () => setTts(!voice.tts));
$('wake').addEventListener('click', () => { voice.wake = !voice.wake; jcode.prefs({ wake: voice.wake }); paint(); });
$('stable').addEventListener('click', () => {
  voice.engine = voice.engine === 'piper' ? 'xtts' : 'piper';
  jcode.prefs({ engine: voice.engine });
  paint();
  note(voice.engine === 'piper' ? 'РОВНЫЙ ГОЛОС (PIPER)' : 'КАНОНИЧНЫЙ ГОЛОС (XTTS)');
});
$('theme').addEventListener('change', (e) => setTheme(e.target.value));
holoSelect($('theme'));

// agents
const position = (a) => [...agents.values()].indexOf(a) + 1;
const folder = (cwd) => cwd.split(/[\\/]/).filter(Boolean).pop() || '/';

function renderTabs() {
  const tabs = [...agents.values()].map((a, i) => {
    const tab = el('div', ['tab', a === cur && 'active', (a.busy || jobs(a) > 0) && 'working', a.unread && 'unread'].filter(Boolean).join(' '));
    tab.title = a.cwd;
    const x = armed('x', 'Удалить агента', () => removeAgent(a));
    tab.append(el('i'), el('span', '', `${i + 1} · ${folder(a.cwd)}`), x);
    tab.onclick = () => select(a);
    return tab;
  });
  const plus = el('button', 'plus', '＋');
  plus.title = 'Новый агент';
  plus.onclick = newAgent;
  $('tabs').replaceChildren(...tabs, plus);
}

// brings the renderer in line with the agent list held by the main process
function sync(s) {
  for (const [id, a] of agents) {
    if (s.agents.some((x) => x.id === id)) continue;
    a.log.remove();
    agents.delete(id);
  }
  for (const info of s.agents) {
    let a = agents.get(info.id);
    if (!a) {
      a = { id: info.id, log: el('div', 'log hidden'), busy: false, status: '', live: null, stopped: false, unread: false,
        turnOut: 0, out: 0, toolCount: 0, ctx: '—', cost: '$0.00', cards: new Map(), subs: new Map(), read: 0, streamed: new Set(), history: [], draft: '', files: [] };
      agents.set(info.id, a);
      $('logs').append(a.log);
      note(info.sessionId ? 'ПРОШЛАЯ СЕССИЯ ПОДКЛЮЧИТСЯ С ПЕРВЫМ СООБЩЕНИЕМ' : 'ДОБРО ПОЖАЛОВАТЬ, СЭР', a);
    }
    Object.assign(a, { cwd: info.cwd, model: info.model, sessionId: info.sessionId, provider: info.provider || 'claude', ocModel: info.ocModel || '' });
  }
}

function select(a) {
  if (cur && cur !== a && agents.has(cur.id)) { cur.draft = $('input').value; cur.files = files; }
  if (cur !== a) { $('input').value = a.draft; files = a.files; renderFiles(); }
  cur = a;
  a.unread = false;
  for (const x of agents.values()) x.log.classList.toggle('hidden', x !== a);
  jcode.agentActive(a.id);
  closePanel();
  closePopup();
  hideSuggest();
  jcode.slash(a.id).then((l) => { ownSlash = l; });
  renderTabs();
  paintAgent();
  draw();
  show(a);
  loadSessions();
}

async function newAgent() {
  const s = await jcode.agentNew();
  sync(s);
  select(agents.get(s.active));
}

async function removeAgent(a) {
  const s = await jcode.agentDelete(a.id);
  const wasCurrent = a === cur;
  if (wasCurrent) cur = null;
  sync(s);
  if (wasCurrent) { $('input').value = ''; files = []; renderFiles(); select(agents.get(s.active)); } else renderTabs();
}

// menu card
let allSessions = false, headless = 0;
async function loadSessions() {
  const a = cur;
  const [r, s] = await Promise.all([jcode.sessions(allSessions), jcode.state()]);
  if (a !== cur) return;
  headless = r.headless;
  a.sessionId = s.agents.find((x) => x.id === a.id)?.sessionId;
  const folders = new Map([[a.cwd, []]]); // current folder first, the rest by recency
  for (const x of r.list) (folders.get(x.cwd) || folders.set(x.cwd, []).get(x.cwd)).push(new Option(x.title, x.id));
  const options = [new Option('＋ новая сессия', '')];
  for (const [cwd, items] of folders) {
    if (!items.length) continue;
    const group = el('optgroup');
    group.label = cwd.replace(/^\/home\/[^/]+/, '~');
    group.append(...items);
    options.push(group);
  }
  if (a.sessionId && !r.list.some((x) => x.id === a.sessionId)) options.push(new Option('текущая сессия', a.sessionId));
  $('sessions').replaceChildren(...options);
  $('sessions').value = a.sessionId || '';
}
async function deleteSession(id) {
  const r = await jcode.sessionDelete(id);
  if (r.error) return note('НЕ УДАЛЕНО: ' + r.error);
  sync(r.state);
  for (const n of r.cleared) clear(agents.get(n), 'СЕССИЯ УДАЛЕНА В КОРЗИНУ');
  await loadSessions();
}
const sessionsButton = holoSelect($('sessions'), {
  search: true,
  remove: deleteSession,
  footer: (redraw) => button('wide', allSessions ? 'Скрыть служебные сессии' : `Показать служебные (${headless})`,
    async () => { allSessions = !allSessions; await loadSessions(); redraw(); }),
});
holoSelect($('model'));
const CLAUDE_MODELS = [...$('model').options].map((o) => [o.text, o.value]);
const OC_DEFAULT = 'opencode/deepseek-v4.1-flash-free'; // the same as in opencode.js
// the model list follows the provider: Claude's aliases, whatever `opencode models` offers, or the local ones
async function fillModels(a) {
  const p = a.provider || 'claude';
  document.body.dataset.provider = p;
  document.querySelectorAll('#provider button').forEach((b) => b.classList.toggle('on', b.dataset.p === p));
  $('freeNote').textContent = p === 'ollama' ? 'Ollama · модель на этом устройстве, лимитов нет' : 'OpenCode · бесплатные модели';
  let list = CLAUDE_MODELS, value = a.model || '';
  if (p === 'opencode') {
    const r = await jcode.ocModels();
    if (a !== cur) return;
    list = r.found && r.models.length ? r.models.map((m) => [m.replace(/^opencode\//, ''), m]) : [['OpenCode не найден', OC_DEFAULT]];
    value = a.ocModel || OC_DEFAULT;
  } else if (p === 'ollama') {
    const [r, s] = await Promise.all([jcode.olStatus(), jcode.state()]);
    if (a !== cur) return;
    list = r.installed.length ? r.installed.map((m) => [`${m.name} · ${m.gb.toFixed(1)} ГБ`, m.name]) : [['нет моделей — откройте 🧠', '']];
    value = s.olModel || r.installed[0]?.name || '';
    if (!r.installed.length) openPanel('models');
  }
  $('model').replaceChildren(...list.map(([t, v]) => new Option(t, v)));
  $('model').value = value;
}
function show(a) {
  $('dir').textContent = '⌂ ' + a.cwd.replace(/^\/home\/[^/]+/, '~');
  fillModels(a);
}
function clear(a, text) {
  a.log.textContent = '';
  a.live = null;
  a.cards.clear();
  a.subs.clear();
  a.read = 0;
  a.ctx = '—';
  a.cost = '$0.00';
  a.stopped = false;
  setBusy(a, false);
  if (a === cur) paintAgent();
  if (text) note(text, a);
}
async function openSession(id) {
  const a = cur;
  sync(await jcode.configure(a.id, { sessionId: id || null }));
  clear(a, id ? null : 'НОВАЯ СЕССИЯ');
  renderTabs(); // an old session brings its folder along
  if (a === cur) { show(a); loadSessions(); }
  if (!id) return;
  for (const m of await jcode.history(a.id, id)) {
    const node = append(a, el('div', m.role === 'user' ? 'user' : 'bot'));
    if (m.role === 'user') node.textContent = m.text; else node.innerHTML = markdown(m.text);
  }
  a.log.scrollTop = a.log.scrollHeight;
}
$('sessions').addEventListener('change', (e) => openSession(e.target.value));
async function setModel(model) {
  const a = cur;
  sync(await jcode.configure(a.id, a.provider === 'opencode' ? { ocModel: model } : a.provider === 'ollama' ? { olModel: model } : { model }));
  $('model').value = model;
  settleCards(a);
  dropJobs(a);
  setBusy(a, false);
  note('МОДЕЛЬ СМЕНЕНА', a);
}
$('model').addEventListener('change', (e) => setModel(e.target.value));
$('provider').addEventListener('click', async (e) => {
  const p = e.target.dataset?.p, a = cur;
  if (!p || (a.provider || 'claude') === p) return;
  sync(await jcode.configure(a.id, { provider: p }));
  settleCards(a);
  dropJobs(a);
  setBusy(a, false);
  note({ claude: 'ПРОВАЙДЕР: CLAUDE CODE', opencode: 'ПРОВАЙДЕР: OPENCODE (БЕСПЛАТНО)', ollama: 'ПРОВАЙДЕР: OLLAMA (ЛОКАЛЬНО)' }[p], a);
  show(a);
});
// the mouse wheel scrolls the agent tabs sideways
$('tabs').addEventListener('wheel', (e) => {
  if (!e.deltaY || e.deltaX) return;
  e.preventDefault();
  $('tabs').scrollLeft += e.deltaY;
}, { passive: false });
$('dir').addEventListener('click', () => {
  const a = cur;
  browse($('dir'), { start: a.cwd, dirsOnly: true, pick: async (dir) => {
    const before = a.cwd;
    sync(await jcode.setDir(a.id, dir));
    if (a.cwd === before) return;
    clear(a, 'ПАПКА СМЕНЕНА');
    renderTabs();
    if (a === cur) { show(a); loadSessions(); }
  } });
});
$('mini').append($('reactor').querySelector('svg').cloneNode(true));
$('mini').addEventListener('click', () => jcode.window('hide'));

// plugins and commands take the place of the chat log
function closePanel() {
  $('panel').classList.add('hidden');
  $('logs').classList.remove('hidden');
  $('plugins').classList.remove('on');
  $('cmds').classList.remove('on');
  $('vpn').classList.remove('on');
  $('models').classList.remove('on');
}
function openPanel(kind) {
  closePanel();
  $('panel').dataset.kind = kind;
  $('panel').classList.remove('hidden');
  $('logs').classList.add('hidden');
  $(kind === 'commands' ? 'cmds' : kind).classList.add('on');
  ({ plugins: pluginsView, vpn: vpnView, commands: commandsView, models: modelsView })[kind]();
}
const toggle = (kind) => (!$('panel').classList.contains('hidden') && $('panel').dataset.kind === kind ? closePanel() : openPanel(kind));
$('plugins').addEventListener('click', () => toggle('plugins'));
$('cmds').addEventListener('click', () => toggle('commands'));
$('vpn').addEventListener('click', () => toggle('vpn'));
$('models').addEventListener('click', () => toggle('models'));

// ----- a look at the screen, only with the user's leave
function lookCard(a, m) {
  const box = el('div', 'confirm look');
  box.dataset.look = m.id;
  box.append(el('span', '', `Разрешить посмотреть на экран?${m.why ? ' — ' + m.why : ''}`));
  for (const [text, answer, cls] of [['Да', 'yes', 'yes'], ['Нет', 'no', ''], ['На эту сессию', 'session', '']]) {
    const b = el('button', cls, text);
    b.onclick = () => { box.remove(); jcode.lookReply(m.id, answer); };
    box.append(b);
  }
  append(a, box);
  a.log.scrollTop = a.log.scrollHeight;
  if (a !== cur) { a.unread = true; renderTabs(); }
}
const paintEyes = (on) => { $('eyes').classList.toggle('on', on); $('eyes').title = on ? 'Модель может просить снимок экрана (спросит разрешения)' : 'Просмотр экрана выключен'; };
$('eyes').addEventListener('click', () => {
  const on = !$('eyes').classList.contains('on');
  paintEyes(on);
  jcode.prefs({ eyes: on });
  note(on ? 'ЗРЕНИЕ: ПО РАЗРЕШЕНИЮ' : 'ЗРЕНИЕ ВЫКЛЮЧЕНО');
});

// ----- the canvas: pictures and diagrams from the model
const pictures = [];
let drawing = 0;
function canvasView(open) {
  const p = pictures[drawing];
  $('canvas').classList.toggle('hidden', !open || !p);
  $('canvasOpen').classList.toggle('hidden', !p);
  $('canvasOpen').classList.toggle('on', open);
  if (p) {
    $('canvasImg').src = p.src;
    $('canvasTitle').textContent = p.title;
    $('canvasAt').textContent = `${drawing + 1}/${pictures.length}`;
  }
  shape();
}
function paintCanvas(m) {
  pictures.push(m);
  if (pictures.length > 20) pictures.shift();
  drawing = pictures.length - 1;
  canvasView(true);
}
const leaf = (step) => { drawing = Math.max(0, Math.min(pictures.length - 1, drawing + step)); canvasView(true); };
$('canvasPrev').addEventListener('click', () => leaf(-1));
$('canvasNext').addEventListener('click', () => leaf(1));
$('canvasClose').addEventListener('click', () => canvasView(false));
$('canvasOpen').addEventListener('click', () => canvasView($('canvas').classList.contains('hidden')));

// ----- local models and what to do when a limit runs out
const gb = (v) => `${v.toFixed(1)} ГБ`;
let pullBar = null; // { fill, text } of the download shown in the panel
function pullProgress(m) {
  if (!pullBar) return;
  const part = m.total ? m.done / m.total : 0;
  pullBar.fill.style.width = `${Math.round(part * 100)}%`;
  pullBar.text.textContent = `${m.model ? m.model + ': ' : ''}${m.status || ''}${m.total ? ` · ${gb(m.done / 1e9)} из ${gb(m.total / 1e9)}` : ''}`;
}
async function limitCard(a, m) {
  const text = `Лимит ${m.from} исчерпан.`;
  if (m.auto) {
    note(`${text} ПЕРЕКЛЮЧАЮСЬ НА ${m.toName.toUpperCase()}`, a);
    sync(await jcode.state());
    if (a === cur) show(a);
    return setBusy(a, true);
  }
  const box = el('div', 'confirm');
  const yes = el('button', 'yes', 'Да'), no = el('button', '', 'Нет');
  no.onclick = () => box.remove();
  yes.onclick = async () => {
    box.remove();
    sync(await jcode.limitGo(a.id));
    setBusy(a, true);
    if (a === cur) show(a);
  };
  box.append(el('span', '', `${text} Повторить запрос на ${m.toName}?`), yes, no);
  append(a, box);
  a.log.scrollTop = a.log.scrollHeight;
}

async function modelsView() {
  $('panel').replaceChildren(el('div', 'note', 'СМОТРЮ ЖЕЛЕЗО И МОДЕЛИ…'));
  const [r, s] = await Promise.all([jcode.olStatus(), jcode.state()]);
  if ($('panel').dataset.kind !== 'models') return;
  const choose = (value, options, pick) => {
    const x = el('select');
    x.append(...Object.entries(options).map(([v, t]) => new Option(t, v)));
    x.value = value;
    x.onchange = () => { jcode.prefs(pick(x.value)); };
    holoSelect(x);
    return x;
  };
  const line = (title, control) => {
    const row = el('div', 'row'), text = el('div');
    text.append(el('b', '', title));
    row.append(text, control);
    return row;
  };
  const render = (r) => {
    if ($('panel').dataset.kind !== 'models') return;
    const status = el('div', 'note', r.failed || r.error || ''), rows = el('div', 'rows'), meter = el('div', 'meter'), fill = el('i'), text = el('div', 'note', '');
    meter.append(fill);
    meter.classList.add('hidden');
    pullBar = { fill, text };
    const busy = async (job, button) => {
      $('panel').querySelectorAll('button.job').forEach((b) => { b.disabled = true; });
      button.textContent = '…';
      meter.classList.remove('hidden');
      const next = await job();
      render(next);
      if (cur) show(cur);
    };
    const hw = el('div', 'note', `${r.hw.gpu ? `${r.hw.gpu.name}: свободно ${r.hw.gpu.free.toFixed(1)} из ${r.hw.gpu.total.toFixed(1)} ГБ · ` : ''}ОЗУ ${r.hw.ram.toFixed(0)} ГБ`);
    const parts = [el('h4', '', 'КОГДА ЛИМИТ КОНЧИЛСЯ'),
      line('Что делать', choose(s.onLimit, { ask: 'спрашивать', auto: 'переключать самому', off: 'ничего' }, (v) => ({ onLimit: (s.onLimit = v) }))),
      line('Куда переходить', choose(s.fallback, { opencode: 'OpenCode (бесплатно)', ollama: 'Ollama (локально)' }, (v) => ({ fallback: (s.fallback = v) }))),
      el('h4', '', 'ЛОКАЛЬНЫЕ МОДЕЛИ · OLLAMA'), hw, status];
    if (!r.found) {
      const how = r.install || {};
      const go = el('button', 'chip job on', how.how === 'manual' ? 'открыть сайт' : `установить${how.gb ? ' · ' + gb(how.gb) : ''}`);
      go.onclick = () => (how.how === 'manual' ? jcode.open('https://ollama.com/download') : busy(() => jcode.olInstall(), go));
      rows.append(line(how.note || 'Ollama не установлена. Ставится в ~/.local/share/jcode, без прав администратора.', go));
    } else {
      for (const m of r.catalog) {
        const have = r.installed.find((x) => x.name === m.name);
        const row = el('div', 'row'), about = el('div');
        const where = { gpu: 'влезает в видеопамять', cpu: 'на процессоре / частично', no: 'не потянет' }[m.fit];
        about.append(el('b', '', `${m.name} · ${gb(m.gb)}${m.name === r.recommended ? ' ★ совет' : ''}`), el('span', '', `${where} · ${m.about}`));
        row.title = m.about;
        const act = el('button', 'chip job' + (have ? '' : ' on'), have ? 'удалить' : 'скачать');
        act.disabled = !have && m.fit === 'no';
        act.onclick = () => busy(() => (have ? jcode.olRemove(m.name) : jcode.olPull(m.name)), act);
        row.append(about, act);
        rows.append(row);
      }
      for (const m of r.installed.filter((x) => !r.catalog.some((c) => c.name === x.name))) {
        const del = el('button', 'chip job', 'удалить');
        del.onclick = () => busy(() => jcode.olRemove(m.name), del);
        rows.append(line(`${m.name} · ${gb(m.gb)}`, del));
      }
    }
    const warn = el('div', 'note', `Локальная модель отвечает медленнее и заметно слабее Claude. Контекст ${r.context / 1024}k, без плагинов и MCP.`);
    $('panel').replaceChildren(...parts, meter, text, rows, warn);
  };
  render(r);
}
$('mem').addEventListener('click', () => {
  if (!cur) return;
  append(cur, el('div', 'user', '🔁 Синхронизация памяти…'));
  setBusy(cur, true, cur.busy ? cur.status : '');
  jcode.memSync(cur.id);
});

async function pluginsView() {
  $('panel').replaceChildren(el('div', 'note', 'ЗАГРУЖАЮ ПЛАГИНЫ…'));
  const r = await jcode.plugins();
  if ($('panel').dataset.kind !== 'plugins') return;
  if (r.error) return $('panel').replaceChildren(el('div', 'error', r.error));
  const search = el('input'), list = el('div', 'rows'), status = el('div', 'note', '');
  search.placeholder = `Поиск среди ${r.list.length} плагинов`;
  const count = () => { status.textContent = `ВКЛЮЧЕНО ${r.list.filter((p) => p.enabled).length} ИЗ ${r.list.length}`; };
  const rows = r.list.sort((x, y) => x.name.localeCompare(y.name)).map((p) => {
    const row = el('div', 'row'), text = el('div'), sw = el('button', 'chip', '');
    text.append(el('b', '', p.name), el('span', '', p.about));
    text.title = p.about;
    const mark = () => { sw.textContent = p.enabled ? 'вкл' : 'выкл'; sw.classList.toggle('on', p.enabled); };
    sw.onclick = async () => {
      sw.disabled = true;
      sw.textContent = '…';
      const res = await jcode.pluginToggle(p.id, !p.enabled);
      sw.disabled = false;
      if (res.error) status.textContent = res.error; else { p.enabled = !p.enabled; count(); }
      mark();
    };
    mark();
    row.append(text, sw);
    row.dataset.q = `${p.name} ${p.about} ${p.id}`.toLowerCase();
    return row;
  });
  list.append(...rows);
  search.oninput = () => rows.forEach((x) => x.classList.toggle('hidden', !x.dataset.q.includes(search.value.toLowerCase())));
  count();
  $('panel').replaceChildren(search, status, list);
}

async function vpnView() {
  $('panel').replaceChildren(el('div', 'note', 'ЗАГРУЖАЮ VPN…'));
  let s = await jcode.vpnStatus();
  if ($('panel').dataset.kind !== 'vpn') return;
  const render = () => {
    const list = el('div', 'rows'), status = el('div', 'note', '');
    const protoName = { vless: 'VLESS', vmess: 'VMess', trojan: 'Trojan', ss: 'Shadowsocks', hysteria2: 'Hysteria2', tuic: 'TUIC', wg: 'WireGuard' };
    status.textContent = `Ядро sing-box: ${s.backend ? 'готово' : 'не скачано'} · ${s.up ? 'ПОДКЛЮЧЕНО' : 'выключено'}${s.active?.name ? ' · ' + s.active.name : ''}`;
    for (const sub of s.subs || []) {
      const row = el('div', 'row'), text = el('div');
      const active = s.up && s.active?.subId === sub.id;
      const on = el('button', 'chip' + (active ? ' on' : ''), active ? 'выкл' : 'вкл');
      const del = el('button', 'chip on', '✕'), pick = el('select');
      pick.append(...(sub.nodes || []).map((n, i) => new Option(`${protoName[n.proto] || n.proto} · ${n.name}`, String(i))));
      pick.value = String(Math.min(sub.nodes?.length - 1, active ? s.active.node : 0));
      let host = sub.url;
      try { host = new URL(sub.url).host; } catch {}
      text.append(el('b', '', host), el('span', '', sub.error ? 'ошибка: ' + sub.error : `${sub.nodes.length} узлов`));
      text.title = sub.url;
      on.onclick = async () => {
        on.disabled = true; on.textContent = '…';
        if (active) s = await jcode.vpnDisconnect();
        else s = await jcode.vpnConnect(sub.id, +pick.value);
        if (s.error) { status.textContent = 'Ошибка: ' + s.error; on.disabled = false; on.textContent = 'вкл'; return; }
        render();
      };
      del.onclick = async () => { s = await jcode.vpnRemove(sub.id); render(); };
      const ref = el('button', 'chip', '↻');
      ref.title = 'Обновить подписку';
      ref.onclick = async () => { ref.disabled = true; ref.textContent = '…'; s = await jcode.vpnRefresh(sub.id); render(); };
      row.append(text, pick, on, ref, del);
      list.append(row);
    }
    if (!(s.subs || []).length) list.append(el('div', 'note', 'Подписок нет. Вставьте ссылку ниже.'));
    const form = el('form', 'add'), url = el('input'), add = el('button', '', 'Добавить подписку');
    url.placeholder = 'подписка: https://…, happ://add/…, happ://crypt4/…, incy://crypt1/… (vless, vmess, trojan, ss, hysteria2, tuic)';
    form.append(url, add);
    form.onsubmit = async (e) => {
      e.preventDefault();
      if (!url.value.trim()) return;
      add.disabled = true; add.textContent = 'ЗАГРУЖАЮ…';
      const r = await jcode.vpnAdd(url.value.trim());
      add.disabled = false; add.textContent = 'Добавить подписку';
      if (r.error) { status.textContent = 'Ошибка: ' + r.error; return; }
      s = r; render();
    };
    const hint = el('div', 'help');
    hint.append(el('code', '', 'TUN поднимает sing-box: интерфейс jcode, весь трафик через выбранный узел. Ссылки happ://add/…, happ://crypt/…, happ://crypt4, incy://crypt1, incy://add/… разворачиваются внутри http(s)-подписки.'));
    const core = el('button', 'chip', s.backend ? 'ядро на месте' : 'скачать ядро sing-box');
    core.disabled = !!s.backend;
    core.onclick = async () => {
      core.disabled = true; core.textContent = 'СКАЧИВАЮ ЯДРО…';
      const r = await jcode.vpnPrepare();
      if (r.error || r.core?.error) status.textContent = 'Ошибка ядра: ' + (r.error || r.core.error);
      s = r; render();
    };
    hint.append(core);
    if (s.lastError) hint.append(el('code', '', s.lastError.split('\n').slice(-2).join(' ')));
    $('panel').replaceChildren(el('h4', '', 'VPN · TUN'), status, list, form, hint);
  };
  render();
}

function commandsView() {
  const list = el('div', 'rows'), form = el('form', 'add');
  const kinds = { open: 'открыть', shell: 'терминал', prompt: 'запрос Claude' };
  const save = async (next) => { commands = await jcode.saveCommands(next); commandsView(); };
  for (const c of commands) {
    const row = el('div', 'row'), text = el('div'), del = el('button', 'chip on', '✕');
    text.append(el('b', '', `«${c.phrase}»`), el('span', '', `${kinds[c.type]}: ${c.value}`));
    del.onclick = () => save(commands.filter((x) => x !== c));
    row.append(text, del);
    list.append(row);
  }
  const phrase = el('input'), type = el('select'), value = el('input');
  phrase.placeholder = 'Фраза, например «рабочий режим»';
  type.append(...Object.entries(kinds).map(([v, t]) => new Option(t, v)));
  const hints = { open: 'Программа, путь или https://…', shell: 'Команда sh', prompt: 'Текст запроса для Claude' };
  type.onchange = () => { value.placeholder = hints[type.value]; };
  type.onchange();
  form.append(phrase, type, value, el('button', '', 'Добавить команду'));
  holoSelect(type);
  form.onsubmit = (e) => {
    e.preventDefault();
    const key = normalize(phrase.value);
    if (!key || !value.value.trim()) return;
    save([...commands.filter((x) => normalize(x.phrase) !== key), { phrase: phrase.value.trim(), type: type.value, value: value.value.trim() }]);
  };
  const help = el('div', 'help');
  help.append(...BUILTINS.filter(([d]) => d).map(([d]) => el('code', '', d)));
  $('panel').replaceChildren(el('h4', '', 'МОИ КОМАНДЫ'), list, form, el('h4', '', 'ВСТРОЕННЫЕ'), help);
}

// the window covers the screen; only the cards are visible and clickable
const panels = [...document.querySelectorAll('.card')];
// how each card is turned at rest: around its outer screen edge, so the inner side recedes
const TILT = window.JCODE_TILT || { core: [15, -5], context: [15, 0], menu: [15, 5], chat: [-15, 0], canvas: [-5, -4] };
// parallax: the panels also follow the cursor
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
const clamp = (v) => Math.max(-1, Math.min(1, v));
let frame = 0, cursor = [null, null];
const floating = () => (popup ? [...panels, popup.box] : panels);
// px, py: cursor position, or null when it is away (only the static tilt remains)
const pose = (px, py) => {
  for (const c of floating()) {
    const d = +c.dataset.depth;
    let [ry, rx] = TILT[c.panel || c.id], x = 0, y = 0;
    if (px !== null) {
      x = px / innerWidth - .5;
      y = py / innerHeight - .5;
      ry += clamp((px - c.offsetLeft - c.offsetWidth / 2) / innerWidth) * 2;
      rx += clamp(-(py - c.offsetTop - c.offsetHeight / 2) / innerHeight) * 2;
    }
    c.style.transform = `translate(${Math.round(x * d)}px, ${Math.round(y * d)}px) rotateY(${ry.toFixed(2)}deg) rotateX(${rx.toFixed(2)}deg)`;
  }
};
// the visible region follows the projected (tilted) outlines, padded for glow and parallax
const shape = () => {
  const shown = floating().filter((c) => !c.classList.contains('hidden'));
  shown.forEach((c) => { c.style.transition = 'none'; });
  pose(null);
  const rects = shown.map((c) => {
    const r = c.getBoundingClientRect();
    const x = Math.max(0, Math.floor(r.left - 30)), y = Math.max(0, Math.floor(r.top - 30));
    return { x, y, width: Math.min(innerWidth, Math.ceil(r.right + 30)) - x, height: Math.min(innerHeight, Math.ceil(r.bottom + 30)) - y };
  });
  jcode.shape(rects);
  requestAnimationFrame(() => shown.forEach((c) => { c.style.transition = ''; }));
};
addEventListener('resize', shape);
panels.forEach((c) => c.addEventListener('animationend', (e) => { if (e.target === c && e.animationName === 'boot') shape(); }));
shape();
document.addEventListener('mousemove', (e) => {
  cursor = [e.clientX, e.clientY];
  if (calm || frame) return;
  frame = requestAnimationFrame(() => { frame = 0; pose(...cursor); });
});
document.documentElement.addEventListener('mouseleave', () => { cursor = [null, null]; pose(null); });
// after the shape was measured at rest, return to where the cursor holds the panels
function repose() { if (!calm) requestAnimationFrame(() => pose(...cursor)); }

$('limits').addEventListener('click', () => { $('checked').textContent = 'запрашиваю лимиты…'; jcode.usage().then(limits); });
jcode.usage().then(limits);

jcode.state().then((s) => {
  document.documentElement.dataset.theme = $('theme').value = s.theme;
  Object.assign(voice, { tts: s.tts, wake: s.wake, engine: s.engine });
  paint();
  paintEyes(s.eyes);
  sync(s);
  select(agents.get(s.active));
  jcode.voiceStatus().then((ready) => { voice.ready ||= ready; });
});
