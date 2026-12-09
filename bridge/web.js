// window.jcode for the phone: what preload.js is on the desktop. JNative is the Android side (voice, links).
(() => {
  const native = window.JNative;
  const rpc = async (name, ...args) => {
    const r = await fetch('/rpc', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, args }) });
    if (!r.ok) throw new Error(`мост: ${name} ${r.status}`);
    return (await r.json()).result;
  };
  let queue = Promise.resolve(); // one-way messages keep their order
  const send = (name, ...args) => { queue = queue.then(() => rpc(name, ...args)).catch((e) => console.error(e)); };
  const call = (name) => (...args) => queue.then(() => rpc(name, ...args));
  const base64 = (buf) => { let s = ''; for (const b of new Uint8Array(buf)) s += String.fromCharCode(b); return btoa(s); };

  let onCli = () => {}, events;
  const listen = () => {
    events = new EventSource('/events');
    events.onmessage = (e) => { const { ch, msg } = JSON.parse(e.data); if (ch === 'cli') onCli(msg); };
    // EventSource retries forever, so a dead bridge has to be noticed by time
    let gone = null;
    events.onopen = () => { clearTimeout(gone); gone = null; };
    events.onerror = () => { gone ??= setTimeout(() => native?.lost(), 6000); };
  };

  // the desktop's tilt is made for a wide screen; here the cards lean gently, like a console seen from below
  window.JCODE_TILT = { core: [0, 7], context: [-7, 0], menu: [7, 0], chat: [0, -2], canvas: [0, 3] };

  window.jcode = {
    olStatus: call('olStatus'), olInstall: call('olInstall'), olPull: call('olPull'), olRemove: call('olRemove'), limitGo: call('limitGo'),
    memSync: (id) => send('memSync', id),
    lookReply: (id, answer) => send('lookReply', id, answer),
    vpnStatus: async () => ({ subs: [] }),
    ocModels: call('ocModels'), state: call('state'), usage: call('usage'), ls: call('ls'), sessions: call('sessions'), sessionDelete: call('sessionDelete'),
    slash: call('slash'), history: call('history'), configure: call('configure'), setDir: call('setDir'),
    agentNew: call('agentNew'), agentDelete: call('agentDelete'), plugins: call('plugins'), pluginToggle: call('pluginToggle'),
    commands: call('commands'), saveCommands: call('saveCommands'), custom: call('custom'),
    saveImage: (data, ext) => rpc('saveImage', base64(data), ext),
    prompt: (id, text, files) => send('prompt', id, text, files),
    interrupt: (id) => send('interrupt', id),
    agentActive: (id) => send('agentActive', id),
    prefs: (p) => send('prefs', p),
    filePath: () => '',
    // phone actions first (timer, torch, apps...); what the phone does not know goes to the bridge
    action: async (name, arg) => { const r = native?.action(name, String(arg ?? '')); return r != null ? r : rpc('action', name, arg); },
    shape: () => {},
    voice: (m) => native?.voice(JSON.stringify(m)),
    voiceStatus: async () => !!native?.voiceReady(),
    onVoice: (fn) => { window.jcodeVoice = fn; },
    window: () => native?.hide(),
    open: (u) => (native ? native.open(u) : window.open(u)),
    onCli: (fn) => { onCli = fn; listen(); },
  };

  const overlay = /[?&]overlay=1/.test(location.search);
  addEventListener('DOMContentLoaded', () => {
    document.body.classList.toggle('overlay', overlay);
    // over other apps: a tap on the empty part closes the sheet
    if (overlay) document.addEventListener('click', (e) => { if (!e.target.closest('.card, .popup')) native.hide(); });
    const core = document.getElementById('core'), input = document.getElementById('input');
    const talk = (on) => { document.body.classList.toggle('talking', on); setTimeout(() => dispatchEvent(new Event('resize')), 30); };
    const menu = document.createElement('button');
    menu.id = 'drawer';
    menu.textContent = overlay ? '⤢' : '☰';
    // in the sheet the button opens the full app; in the app it folds and unfolds the console
    menu.onclick = (e) => { e.stopPropagation(); if (overlay) native.openApp(); else talk(!document.body.classList.contains('talking')); };
    core.append(menu);
    if (native && !overlay) {
      const settings = document.createElement('button');
      settings.id = 'bridge';
      settings.textContent = '⚙';
      settings.title = 'Мост и разрешения';
      settings.onclick = () => native.settings();
      core.append(settings);
    }
    if (!overlay) {
      input.addEventListener('focus', () => talk(true));
      document.getElementById('form').addEventListener('submit', () => talk(true), true);
    }
    // parallax follows the tilt of the phone instead of a mouse: the same pose() as on the desktop
    const clamp = (v) => Math.max(-1, Math.min(1, v));
    let frame = 0, rest = null;
    addEventListener('deviceorientation', (e) => {
      if (frame || e.gamma === null) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        // the way the phone is held becomes the middle, and slowly follows it
        rest = rest ? { g: rest.g + (e.gamma - rest.g) * .02, b: rest.b + (e.beta - rest.b) * .02 } : { g: e.gamma, b: e.beta };
        const x = clamp((e.gamma - rest.g) / 25), y = clamp((e.beta - rest.b) / 25);
        pose(innerWidth * (.5 + x), innerHeight * (.5 + y));
        document.body.style.setProperty('--px', `${(-x * 30).toFixed(0)}px`);
        document.body.style.setProperty('--py', `${(-y * 30).toFixed(0)}px`);
      });
    });
    // Android's back button
    window.jcodeBack = () => {
      if (document.querySelector('.popup')) { closePopup(); return true; }
      if (!document.getElementById('panel').classList.contains('hidden')) { closePanel(); return true; }
      if (!document.getElementById('canvas').classList.contains('hidden')) { document.getElementById('canvasClose').click(); return true; }
      if (document.body.classList.contains('talking')) { input.blur(); talk(false); return true; }
      return false;
    };
  });
})();
