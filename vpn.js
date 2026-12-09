// vpn.js — VPN-вкладка JCode: подписки и TUN через sing-box.
// sing-box выбран вместо «чистого» Xray: он умеет всё, что Xray (VLESS/REALITY, VMess, Trojan,
// Shadowsocks), плюс Hysteria2/TUIC/WireGuard, и сам поднимает TUN. Одно ядро вместо двух.
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const https = require('https');
const { spawn, execFile } = require('child_process');

const IFACE = 'jcode';
const TAG = 'proxy';
const ANDROID = process.platform === 'android' || !!process.env.JCODE_BRIDGE; // Termux: десктопное ядро не подходит
const API = 'https://api.github.com/repos/SagerNet/sing-box/releases/latest';

const which = (bin) => {
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : [''];
  for (const d of (process.env.PATH || '').split(path.delimiter)) {
    for (const e of exts) {
      const f = path.join(d, bin + e);
      try { if (fs.existsSync(f)) return f; } catch {}
    }
  }
  return null;
};

const b64 = (s) => Buffer.from(String(s).replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');

function splitHostPort(hp) {
  hp = String(hp).replace(/\/.*$/, '');
  const m = /^\[([^\]]+)\]:(\d+)$/.exec(hp);
  if (m) return [m[1], +m[2]];
  const i = hp.lastIndexOf(':');
  return i < 0 ? [hp, 443] : [hp.slice(0, i), +hp.slice(i + 1)];
}

// ---------- разбор ссылок подписки в outbound-объекты sing-box ----------
function tlsOf(q, server, optional) {
  const security = (q.get('security') || '').toLowerCase();
  if (optional && (!security || security === 'none')) return undefined;
  const sni = q.get('sni') || q.get('host') || server;
  const tls = { enabled: true, server_name: sni };
  if (q.get('allowinsecure') === '1' || q.get('insecure') === '1') tls.insecure = true;
  const alpn = q.get('alpn');
  if (alpn) tls.alpn = alpn.split(',').map((x) => x.trim()).filter(Boolean);
  const fp = q.get('fp');
  if (security === 'reality') {
    tls.reality = { enabled: true, public_key: q.get('pbk') || '', short_id: q.get('sid') || '' };
    tls.utls = { enabled: true, fingerprint: fp || 'chrome' };
  } else if (fp) tls.utls = { enabled: true, fingerprint: fp };
  return tls;
}

function transportOf(q, server) {
  const t = (q.get('type') || 'tcp').toLowerCase();
  if (t === 'ws' || t === 'websocket') {
    const o = { type: 'ws', path: q.get('path') || '/' };
    const h = q.get('host');
    if (h) o.headers = { Host: h };
    return o;
  }
  if (t === 'grpc') return { type: 'grpc', service_name: q.get('serviceName') || q.get('path') || '' };
  if (t === 'http' || t === 'h2') return { type: 'http', host: [q.get('host') || server], path: q.get('path') || '/' };
  return undefined;
}

function vmessNode(s) {
  const j = JSON.parse(b64(s.slice(s.indexOf('://') + 3)));
  const out = { type: 'vmess', tag: TAG, server: j.add, server_port: +j.port, uuid: j.id, security: j.scy || 'auto', alter_id: +j.aid || 0 };
  if (j.tls === 'tls') {
    out.tls = { enabled: true, server_name: j.sni || j.host || j.add, utls: { enabled: true, fingerprint: j.fp || 'chrome' } };
    if (j.alpn) out.tls.alpn = String(j.alpn).split(',').filter(Boolean);
  }
  const net = (j.net || 'tcp').toLowerCase();
  if (net === 'ws') out.transport = { type: 'ws', path: j.path || '/', ...(j.host ? { headers: { Host: j.host } } : {}) };
  if (net === 'grpc') out.transport = { type: 'grpc', service_name: j.path || '' };
  if (net === 'h2' || net === 'http') out.transport = { type: 'http', host: [j.host || j.add], path: j.path || '/' };
  return { name: j.ps || `${j.add}:${j.port}`, proto: 'vmess', out };
}

function ssNode(s) {
  const h = s.indexOf('#');
  const name = h >= 0 ? decodeURIComponent(s.slice(h + 1)) : 'Shadowsocks';
  const body = (h >= 0 ? s.slice(5, h) : s.slice(5)).split('?')[0];
  const at = body.lastIndexOf('@');
  let method, password, host, port;
  if (at >= 0) {
    let user = body.slice(0, at);
    if (!user.includes(':')) user = b64(user);
    [method, password] = user.split(':');
    [host, port] = splitHostPort(body.slice(at + 1));
  } else {
    const dec = b64(body);
    const at2 = dec.lastIndexOf('@');
    [method, password] = dec.slice(0, at2).split(':');
    [host, port] = splitHostPort(dec.slice(at2 + 1));
  }
  return {
    name, proto: 'ss',
    out: { type: 'shadowsocks', tag: TAG, server: host, server_port: +port, method: decodeURIComponent(method), password: decodeURIComponent(password) },
  };
}

function parseNode(link) {
  const s = String(link || '').trim();
  const m = /^([a-z0-9]+):\/\//i.exec(s);
  if (!m) return null;
  const proto = m[1].toLowerCase();
  try {
    if (proto === 'vmess') return vmessNode(s);
    if (proto === 'ss') return ssNode(s);
    const u = new URL(s);
    const q = u.searchParams;
    const server = u.hostname.replace(/^\[|\]$/g, '');
    const port = +(u.port || q.get('port') || 443);
    const name = decodeURIComponent((u.hash || '').slice(1)) || `${server}:${port}`;
    if (proto === 'vless') {
      return {
        name, proto,
        out: { type: 'vless', tag: TAG, server, server_port: port, uuid: decodeURIComponent(u.username), flow: q.get('flow') || undefined, tls: tlsOf(q, server, true), transport: transportOf(q, server) },
      };
    }
    if (proto === 'trojan') {
      return {
        name, proto,
        out: { type: 'trojan', tag: TAG, server, server_port: port, password: decodeURIComponent(u.username), tls: tlsOf(q, server, false), transport: transportOf(q, server) },
      };
    }
    if (proto === 'hysteria2' || proto === 'hy2') {
      const out = {
        type: 'hysteria2', tag: TAG, server, server_port: port, password: decodeURIComponent(u.username || u.password || ''),
        tls: { enabled: true, server_name: q.get('sni') || server, alpn: ['h3'], insecure: q.get('insecure') === '1' || q.get('allowinsecure') === '1' },
      };
      const obfs = q.get('obfs');
      if (obfs) out.obfs = { type: 'salamander', password: q.get('obfs-password') || q.get('obfsParam') || '' };
      return { name, proto: 'hysteria2', out };
    }
    if (proto === 'tuic') {
      return {
        name, proto,
        out: {
          type: 'tuic', tag: TAG, server, server_port: port, uuid: decodeURIComponent(u.username), password: decodeURIComponent(u.password || ''),
          tls: { enabled: true, server_name: q.get('sni') || server, alpn: ['h3'], insecure: q.get('allow_insecure') === '1' || q.get('insecure') === '1' },
        },
      };
    }
  } catch { return null; }
  return null;
}

// ---------- WireGuard .conf -> sing-box ----------
function wgNode(text, idx) {
  const sec = (n) => (new RegExp(`^\\s*${n}\\s*=\\s*(.+)$`, 'im').exec(text) || [])[1];
  const peer = text.split(/\[Peer\]/i)[1] || '';
  const endpoint = (/(?:^|\n)\s*Endpoint\s*=\s*(.+)/i.exec(peer) || [])[1] || '';
  if (!endpoint) return null;
  const [host, port] = splitHostPort(endpoint.trim());
  const address = (sec('Address') || '').split(',').map((x) => x.trim()).filter(Boolean);
  const out = {
    type: 'wireguard', tag: TAG, address,
    private_key: (sec('PrivateKey') || '').trim(),
    peers: [{
      address: host, port: +port,
      public_key: (/(?:^|\n)\s*PublicKey\s*=\s*(.+)/i.exec(peer) || [])[1]?.trim() || '',
      allowed_ips: ['0.0.0.0/0', '::/0'],
      persistent_keepalive_interval: 25,
    }],
  };
  if (sec('MTU')) out.mtu = +sec('MTU');
  const psk = (/(?:^|\n)\s*PresharedKey\s*=\s*(.+)/i.exec(peer) || [])[1];
  if (psk) out.peers[0].pre_shared_key = psk.trim();
  return { name: (sec('Name') || sec('Comment') || `WireGuard ${idx + 1}`).trim(), proto: 'wg', out };
}

// ---------- Xray-конфиг (JSON-подписки) -> узлы sing-box ----------
const LOOPBACK = (h) => ['127.0.0.1', 'localhost', '::1', '0.0.0.0'].includes(String(h || '').toLowerCase());

function xrayOutbound(o) {
  const s = o.settings || {}, st = o.streamSettings || {};
  const net = (st.network || 'tcp').toLowerCase();
  const sec = (st.security || 'none').toLowerCase();
  const tlsSettings = st.tlsSettings || {}, reality = st.realitySettings || {};
  const conv = (server, port) => {
    const server_port = +port;
    const tls = sec === 'tls' || sec === 'reality'
      ? {
          enabled: true,
          server_name: reality.serverName || tlsSettings.serverName || server,
          ...(tlsSettings.allowInsecure ? { insecure: true } : {}),
          ...((reality.serverName || tlsSettings.serverName) ? {} : {}),
          ...(sec === 'reality'
            ? { reality: { enabled: true, public_key: reality.publicKey || '', short_id: reality.shortId || '' }, utls: { enabled: true, fingerprint: reality.fingerprint || 'chrome' } }
            : (tlsSettings.fingerprint ? { utls: { enabled: true, fingerprint: tlsSettings.fingerprint } } : {})),
        }
      : undefined;
    if (tls && tlsSettings.alpn) tls.alpn = tlsSettings.alpn;
    let transport;
    if (net === 'ws') {
      transport = { type: 'ws', path: st.wsSettings?.path || '/' };
      const host = st.wsSettings?.headers?.Host;
      if (host) transport.headers = { Host: host };
    } else if (net === 'grpc') transport = { type: 'grpc', service_name: st.grpcSettings?.serviceName || '' };
    else if (net === 'http' || net === 'h2') transport = { type: 'http', host: st.httpSettings?.host || [server], path: st.httpSettings?.path || '/' };
    return { tls, transport, server, server_port };
  };

  if (o.protocol === 'vless' || o.protocol === 'vmess') {
    const v = (s.vnext || [])[0], u = (v?.users || [])[0] || {};
    if (!v) return null;
    const c = conv(v.address, v.port);
    if (o.protocol === 'vless') return { type: 'vless', tag: TAG, server: c.server, server_port: c.server_port, uuid: u.id, flow: u.flow || undefined, tls: c.tls, transport: c.transport };
    return { type: 'vmess', tag: TAG, server: c.server, server_port: c.server_port, uuid: u.id, security: u.security || 'auto', alter_id: +u.alterId || 0, tls: c.tls, transport: c.transport };
  }
  if (o.protocol === 'trojan') {
    const v = (s.servers || [])[0];
    if (!v) return null;
    const c = conv(v.address, v.port);
    return { type: 'trojan', tag: TAG, server: c.server, server_port: c.server_port, password: v.password || '', tls: c.tls || { enabled: true, server_name: v.address }, transport: c.transport };
  }
  if (o.protocol === 'shadowsocks') {
    const v = (s.servers || [])[0];
    if (!v) return null;
    return { type: 'shadowsocks', tag: TAG, server: v.address, server_port: +v.port, method: v.method, password: v.password };
  }
  return null;
}

function parseXrayJSON(text) {
  let data;
  try { data = JSON.parse(text); } catch { return []; }
  const confs = Array.isArray(data) ? data : [data];
  const nodes = [];
  confs.forEach((conf, i) => {
    const outs = (conf.outbounds || []);
    const picked = outs.filter((o) => ['vless', 'vmess', 'trojan', 'shadowsocks'].includes(o.protocol) && o.tag !== 'block');
    for (const o of picked) {
      const out = xrayOutbound(o);
      if (!out) continue;
      nodes.push({ name: conf.remarks || conf.remarks2 || `Xray ${i + 1}`, proto: out.type, out });
    }
  });
  return nodes;
}

// ---------- happ:// / incy:// обёртки (диплинки провайдеров) ----------
// Понимаем: happ://add/<url>, incy://import/<url>, ?url=<url>, percent- и base64-запаковку,
// а также шифрованные happ://crypt…(1-4) и incy://crypt1/… (официальные ключи в vendor/).
let incyDecrypt = null, happDecrypt = null;
async function extractWrappedUrl(raw) {
  const s = String(raw || '').trim();
  const m = /^(happ|incy):\/\//i.exec(s);
  if (!m) return null;
  const scheme = m[1].toLowerCase();
  const rest = s.slice(m[0].length);
  const restL = rest.trim().toLowerCase();

  // ----- шифрованные подписки -----
  if (scheme === 'incy' && restL.startsWith('crypt1/')) {
    try {
      if (!incyDecrypt) incyDecrypt = require(path.join(__dirname, 'vendor', 'incy-link-encoder.js')).decryptLink;
      const d = incyDecrypt(s); // synchronous AES-256-GCM
      if (d && d.url) return { url: d.url, name: d.name || '' };
      return { error: 'incy://crypt1/…: внутри нет http(s)-ссылки на подписку' };
    } catch (e) { return { error: `incy://crypt1/…: расшифровка не удалась (${e.message || e})` }; }
  }
  if (scheme === 'happ') {
    if (/^(crypt|crypt[1-4])\//i.test(restL)) {
      try {
        if (!happDecrypt) happDecrypt = require(path.join(__dirname, 'vendor', 'happ-decryptor-crypt14.js')).decryptLinkCrypt14;
        const url = await happDecrypt(s); // RSA PKCS1v15, happ://crypt…-crypt4
        if (url) return { url: String(url).trim() };
        return { error: 'happ://crypt…: внутри нет http(s)-ссылки на подписку' };
      } catch (e) { return { error: `happ://crypt…: расшифровка не удалась (${e.message || e})` }; }
    }
    if (restL.startsWith('crypt5/')) return { error: 'happ://crypt5/… пока не поддерживается (нужно emulation); возьми crypt1-4-вариант или http(s)/incy://crypt1.' };
  }

  let dec = rest;
  try { dec = decodeURIComponent(rest); } catch {}
  // query-параметры
  for (const key of ['url', 'sub', 'subscription', 'link', 'uri', 'target', 'addr', 'address']) {
    const qm = dec.match(new RegExp(`[?&]${key}=([^&]+)`, 'i'));
    if (qm) { let v = qm[1]; try { v = decodeURIComponent(v); } catch {} return { url: v }; }
  }
  // срезаем команду add/subscription/sub/install/import…
  const stripped = dec.replace(/^(add|add-sub|addsub|subscription|sub|install|install-sub|installsub|import|fetch|open|get|connect)\/?/i, '').replace(/^\/+/, '');
  const plain = (stripped.match(/https?:\/\/[^\s"']+/i) || [])[0];
  if (plain) return { url: plain };
  // встроенная в ссылку полезная нагрузка (base64 или чистый список)?
  let payload = stripped;
  if (!payload.includes('://') && payload.length > 8) {
    try {
      const b = Buffer.from(payload.replace(/\s+/g, ''), 'base64').toString('utf8');
      const inUrl = (b.match(/https?:\/\/[^\s"']+/i) || [])[0];
      if (inUrl) return { url: inUrl };
      if (/:\/\/|\[Interface\]/i.test(b)) return { content: b };
    } catch {}
  }
  if (/:\/\/|\[Interface\]/i.test(stripped)) return { content: stripped };
  return {}; // happ:// / incy:// без адреса внутри
}

// ---------- подписка ----------
function parseSubscription(text) {
  let t = String(text || '').trim();
  if (t.startsWith('[') || t.startsWith('{')) {
    const json = parseXrayJSON(t);
    if (json.length) return json;
  }
  if (!/^[a-z0-9]+:\/\//im.test(t) && /^[A-Za-z0-9+/=\s]+$/.test(t)) {
    try {
      t = b64(t.replace(/\s+/g, ''));
      if (t.trim().startsWith('[') || t.trim().startsWith('{')) {
        const json = parseXrayJSON(t);
        if (json.length) return json;
      }
    } catch {}
  }
  const nodes = [];
  if (/\[Interface\]/i.test(t)) {
    t.split(/(?=\[Interface\])/i).filter((x) => /\[Interface\]/i.test(x)).forEach((cfg, i) => {
      const n = wgNode(cfg, i);
      if (n) nodes.push({ ...n, link: null });
    });
    return nodes;
  }
  const links = t.split(/\s+/).filter((x) => /^[a-z0-9]+:\/\//i.test(x));
  for (const link of links) {
    const n = parseNode(link);
    if (n) nodes.push({ name: n.name, proto: n.proto, link });
  }
  return nodes;
}

function buildConfig(out) {
  const cfg = {
    log: { level: 'warn', timestamp: true },
    inbounds: [{
      type: 'tun', tag: 'tun-in', interface_name: IFACE,
      address: ['172.19.0.1/30'], auto_route: true, strict_route: true, stack: 'system',
      // свои таблица и приоритет правил: с чужим TUN на sing-box (стандартные 2022/9000) маршруты смешивались и JCode ничего не получал
      iproute2_table_index: 2024, iproute2_rule_index: 8500,
    }],
    route: {
      auto_detect_interface: true,
      final: TAG,
      rules: [{ ip_is_private: true, outbound: 'direct' }],
    },
  };
  // в sing-box 1.11+ WireGuard — это endpoint, а не outbound
  if (out.type === 'wireguard') {
    cfg.endpoints = [{ ...out, tag: TAG }];
    cfg.outbounds = [{ type: 'direct', tag: 'direct' }];
  } else cfg.outbounds = [{ ...out, tag: TAG }, { type: 'direct', tag: 'direct' }];
  return cfg;
}

// ---------- загрузка ядра с GitHub ----------
function fetchURL(url, redirects = 6) {
  return new Promise((resolve, reject) => {
    const mod = /^https:/i.test(url) ? https : http;
    const req = mod.get(url, { headers: { 'user-agent': 'JCode-VPN' }, timeout: 30000 }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects > 0) {
        res.resume();
        return fetchURL(new URL(res.headers.location, url).href, redirects - 1).then(resolve, reject);
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error(`HTTP ${res.statusCode}`)); }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks)));
    });
    req.on('timeout', () => req.destroy(new Error('таймаут загрузки')));
    req.on('error', reject);
  });
}

const exec = (cmd, args) => new Promise((resolve) => {
  execFile(cmd, args, { timeout: 180000 }, (err, out, errOut) => resolve({
    ok: !err, error: err ? String(errOut || err.message).trim() : '', output: String(out || '').trim(),
  }));
});

function walk(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const f = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(f));
    else out.push(f);
  }
  return out;
}

module.exports = (app) => {
  const dataDir = path.join(app.getPath('userData'), 'vpn');
  const binDir = path.join(dataDir, 'bin');
  const confPath = path.join(dataDir, `${IFACE}.json`);
  const logPath = path.join(dataDir, 'sing-box.log');
  fs.mkdirSync(binDir, { recursive: true });

  const file = () => path.join(app.getPath('userData'), 'vpn.json');
  const load = () => {
    try { return JSON.parse(fs.readFileSync(file())); } catch { return { subs: [] }; }
  };
  const store = (s) => { fs.mkdirSync(path.dirname(file()), { recursive: true }); fs.writeFileSync(file(), JSON.stringify(s, null, 1)); };

  const corePath = () => path.join(binDir, process.platform === 'win32' ? 'sing-box.exe' : 'sing-box');
  const hasCore = () => { try { fs.accessSync(corePath(), fs.constants.X_OK); return true; } catch { return false; } };

  const escalator = () => {
    if (process.platform === 'win32') return 'root'; // sing-box сам просит UAC
    if (process.getuid && process.getuid() === 0) return 'root';
    if (which('pkexec')) return 'pkexec';
    if (which('sudo')) return 'sudo';
    return null;
  };

  let proc = null, esc = 'root', lastError = '';
  const alive = () => !!(proc && proc.exitCode === null);

  const run = (cmd, args) => exec(cmd, args);

  async function ensureCore() {
    if (ANDROID) return { ok: false, error: 'На Android VPN-вкладке нужно отдельное ядро Termux (sing-box под bionic) — пока не встроено' };
    if (hasCore()) return { ok: true };
    if (process.platform === 'win32') {
      const asset = 'windows-amd64.zip';
      const bin = 'sing-box.exe';
      const rel = JSON.parse((await fetchURL(API)).toString('utf8'));
      const a = (rel.assets || []).find((x) => x.name.endsWith(asset));
      if (!a) return { ok: false, error: 'в релизе sing-box нет сборки под Windows' };
      const tmp = path.join(dataDir, 'core.zip');
      fs.writeFileSync(tmp, await fetchURL(a.browser_download_url));
      const out = path.join(dataDir, 'core');
      fs.rmSync(out, { recursive: true, force: true });
      const r = await run('powershell', ['-NoProfile', '-Command', `Expand-Archive -Force '${tmp}' '${out}'`]);
      if (!r.ok) return { ok: false, error: r.error || 'не удалось распаковать ядро' };
      const found = walk(out).find((f) => path.basename(f) === bin);
      if (!found) return { ok: false, error: 'в архиве нет sing-box.exe' };
      fs.copyFileSync(found, corePath());
      return { ok: true };
    }
    const arch = process.arch === 'arm64' ? 'arm64' : process.arch === 'ia32' ? '386' : 'amd64';
    const asset = `linux-${arch}.tar.gz`;
    const rel = JSON.parse((await fetchURL(API)).toString('utf8'));
    const a = (rel.assets || []).find((x) => x.name.endsWith(asset));
    if (!a) return { ok: false, error: `в релизе sing-box нет сборки ${asset}` };
    const tmp = path.join(dataDir, 'core.tar.gz');
    fs.writeFileSync(tmp, await fetchURL(a.browser_download_url));
    const out = path.join(dataDir, 'core');
    fs.rmSync(out, { recursive: true, force: true });
    fs.mkdirSync(out, { recursive: true });
    const r = await run('tar', ['-xzf', tmp, '-C', out]);
    if (!r.ok) return { ok: false, error: r.error || 'не удалось распаковать ядро' };
    const found = walk(out).find((f) => path.basename(f) === 'sing-box');
    if (!found) return { ok: false, error: 'в архиве нет sing-box' };
    fs.copyFileSync(found, corePath());
    fs.chmodSync(corePath(), 0o755);
    return { ok: true };
  }

  async function stop() {
    if (proc) { try { proc.kill('SIGTERM'); } catch {} }
    await new Promise((r) => setTimeout(r, 1500));
    if (proc && proc.exitCode === null) { try { proc.kill('SIGKILL'); } catch {} }
    proc = null;
    const e = escalator();
    const args = ['pkill', '-f', confPath];
    if (e === 'pkexec') await run('pkexec', args);
    else if (e === 'sudo') await run('sudo', ['-n', ...args]);
    else if (e === 'root' && process.platform !== 'win32') await run('pkill', ['-f', confPath]);
  }

  async function start(conf) {
    const core = corePath();
    const args = ['run', '-c', conf];
    const e = escalator();
    if (!e) return { ok: false, error: 'Нужны права администратора: не найдены pkexec/sudo.' };
    esc = e;
    const cmd = e === 'pkexec' ? 'pkexec' : e === 'sudo' ? 'sudo' : core;
    const argv = e === 'pkexec' ? [core, ...args] : e === 'sudo' ? ['-n', core, ...args] : args;
    lastError = '';
    const log = fs.openSync(logPath, 'w');
    const child = spawn(cmd, argv, { stdio: ['ignore', log, log] });
    proc = child;
    child.on('error', (err) => { lastError = err.message; if (proc === child) proc = null; });
    child.on('exit', (code) => {
      if (proc === child) proc = null;
      if (code) { try { lastError = fs.readFileSync(logPath, 'utf8').trim().split('\n').slice(-5).join('\n'); } catch {} }
    });
    await new Promise((r) => setTimeout(r, 2500));
    if (!alive()) return { ok: false, error: lastError || 'sing-box завершился сразу после запуска' };
    return { ok: true };
  }

  return {
    status() {
      const s = load();
      return {
        backend: hasCore() ? 'sing-box' : null,
        platform: process.platform,
        iface: IFACE,
        up: alive(),
        active: s.active || null,
        subs: (s.subs || []).map((x) => ({ id: x.id, url: x.url, at: x.at, error: x.error || null, nodes: (x.nodes || []).map((n) => ({ name: n.name, proto: n.proto })) })),
        lastError: alive() ? '' : lastError,
      };
    },

    async prepare() {
      try {
        const core = await ensureCore();
        return { ...this.status(), core };
      } catch (e) { return { ...this.status(), core: { ok: false, error: e.message || String(e) } }; }
    },

    async add(url) {
      const original = String(url || '').trim();
      let raw = original, embedded = null;
      if (/^(happ|incy):\/\//i.test(raw)) {
        const ex = await extractWrappedUrl(raw);
        if (ex.error) return { error: ex.error };
        if (ex.url) raw = ex.url.trim();
        else if (ex.content) embedded = ex.content;
      }
      if (embedded !== null) return this.addContent(embedded, original);
      if (!/^https?:\/\//i.test(raw)) {
        return { error: 'Не нашёл внутри happ:///incy:// обычную http(s)-ссылку подписки. Открой в боте вариант без «Happ»/«Incy»-обёртки или скопируй вложенный адрес.' };
      }
      try {
        const nodes = parseSubscription((await fetchURL(raw)).toString('utf8'));
        if (!nodes.length) return { error: 'В подписке не найдено ни одной поддерживаемой ссылки (vless/vmess/trojan/ss/hysteria2/tuic/wg) или Xray-конфига' };
        return this.saveNodes(original || raw, nodes);
      } catch (e) { return { error: e.message || String(e) }; }
    },

    addContent(content, sourceUrl = 'embedded') {
      try {
        const nodes = parseSubscription(content);
        if (!nodes.length) return { error: 'Во встроенной в ссылку подписке нет поддерживаемых узлов' };
        return this.saveNodes(sourceUrl, nodes, true);
      } catch (e) { return { error: e.message || String(e) }; }
    },

    saveNodes(url, nodes, embedded = false) {
      const s = load();
      const id = Date.now().toString(36);
      s.subs = s.subs || [];
      const stub = nodes.every((n) => LOOPBACK(n.out && n.out.server));
      const error = stub ? `Провайдер вместо серверов отдал заглушки («${nodes[0].name}»). Обычно это лимит устройств — сбросьте его в боте провайдера и нажмите ↻.` : null;
      s.subs.push({ id, url, at: new Date().toISOString(), error, embedded, nodes: nodes.map((n) => ({ name: n.name, proto: n.proto, link: n.link, out: n.link ? null : n.out })) });
      store(s);
      return { ...this.status(), ...(error ? { error } : {}) };
    },

    async refresh(id) {
      const s = load();
      const sub = (s.subs || []).find((x) => x.id === id);
      if (!sub) return { error: 'Подписка не найдена' };
      if (sub.embedded) return { error: 'Подписка вшита в ссылку целиком — обновить неоткуда. Добавьте обычную http(s)-ссылку или новую happ:///incy://-ссылку.' };
      try {
        let raw = sub.url;
        if (/^(happ|incy):\/\//i.test(raw)) {
          const ex = await extractWrappedUrl(raw);
          if (ex.error) return { error: ex.error };
          if (ex.url) raw = ex.url;
        }
        const nodes = parseSubscription((await fetchURL(raw)).toString('utf8'));
        if (!nodes.length) { sub.error = 'Провайдер вернул пустую подписку'; store(s); return { ...this.status(), error: sub.error }; }
        sub.nodes = nodes.map((n) => ({ name: n.name, proto: n.proto, link: n.link, out: n.link ? null : n.out }));
        sub.at = new Date().toISOString();
        sub.error = nodes.every((n) => LOOPBACK(n.out && n.out.server)) ? `Провайдер отдал заглушки («${nodes[0].name}») — лимит устройств.` : null;
        if (s.active && s.active.subId === id) s.active = null;
        store(s);
        return { ...this.status(), ...(sub.error ? { error: sub.error } : {}) };
      } catch (e) { return { error: e.message || String(e) }; }
    },

    remove(id) {
      const s = load();
      s.subs = (s.subs || []).filter((x) => x.id !== id);
      if (s.active && s.active.subId === id) s.active = null;
      store(s);
      return this.status();
    },

    async connect(id, index = 0) {
      const s = load();
      const sub = (s.subs || []).find((x) => x.id === id);
      if (!sub || !(sub.nodes || []).length) return { error: 'В подписке нет узлов' };
      const node = sub.nodes[index] || sub.nodes[0];
      const parsed = node.link ? parseNode(node.link) : { out: node.out };
      if (!parsed || !parsed.out) return { error: 'Не удалось разобрать узел' };
      if (alive()) await stop();
      const prep = await ensureCore();
      if (!prep.ok) return { error: `Не удалось скачать ядро: ${prep.error}` };
      fs.writeFileSync(confPath, JSON.stringify(buildConfig(parsed.out), null, 1), { mode: 0o600 });
      const r = await start(confPath);
      if (!r.ok) return { error: r.error };
      s.active = { subId: sub.id, node: index, name: node.name, proto: node.proto };
      store(s);
      return this.status();
    },

    async disconnect() {
      await stop();
      const s = load();
      s.active = null;
      store(s);
      return this.status();
    },

    async shutdown() { if (alive()) await stop(); },
  };
};

module.exports.parseNode = parseNode;
module.exports.parseSubscription = parseSubscription;
module.exports.extractWrappedUrl = extractWrappedUrl;
module.exports.buildConfig = buildConfig;
