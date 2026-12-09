const { contextBridge, ipcRenderer, webUtils } = require('electron');
contextBridge.exposeInMainWorld('jcode', {
  state: () => ipcRenderer.invoke('state'),
  usage: () => ipcRenderer.invoke('usage'),
  prompt: (id, t, files) => ipcRenderer.send('prompt', id, t, files),
  memSync: (id) => ipcRenderer.send('memSync', id),
  ls: (dir) => ipcRenderer.invoke('ls', dir),
  saveImage: (data, ext) => ipcRenderer.invoke('saveImage', data, ext),
  filePath: (f) => webUtils.getPathForFile(f),
  ocModels: () => ipcRenderer.invoke('ocModels'),
  olStatus: () => ipcRenderer.invoke('olStatus'),
  olInstall: () => ipcRenderer.invoke('olInstall'),
  olPull: (name) => ipcRenderer.invoke('olPull', name),
  olRemove: (name) => ipcRenderer.invoke('olRemove', name),
  limitGo: (id) => ipcRenderer.invoke('limitGo', id),
  lookReply: (id, answer) => ipcRenderer.send('lookReply', id, answer),
  sessions: (all) => ipcRenderer.invoke('sessions', all),
  sessionDelete: (id) => ipcRenderer.invoke('sessionDelete', id),
  slash: (id) => ipcRenderer.invoke('slash', id),
  history: (id, session) => ipcRenderer.invoke('history', id, session),
  // Windows without the voice module installed: replies are still read by the system voice
  voice: process.platform === 'win32' ? (m) => {
    if (ipcRenderer.sendSync('hasVoice')) return ipcRenderer.send('voice', m);
    if (m.cmd === 'hush') speechSynthesis.cancel();
    if (m.cmd !== 'say') return;
    const line = new SpeechSynthesisUtterance(m.text);
    line.lang = 'ru-RU';
    speechSynthesis.speak(line);
  } : (m) => ipcRenderer.send('voice', m),
  voiceStatus: () => ipcRenderer.invoke('voiceStatus'),
  onVoice: (fn) => ipcRenderer.on('voice', (_, m) => fn(m)),
  prefs: (p) => ipcRenderer.send('prefs', p),
  shape: (r) => ipcRenderer.send('shape', r),
  interrupt: (id) => ipcRenderer.send('interrupt', id),
  configure: (id, p) => ipcRenderer.invoke('configure', id, p),
  setDir: (id, dir) => ipcRenderer.invoke('setDir', id, dir),
  agentNew: () => ipcRenderer.invoke('agentNew'),
  agentDelete: (id) => ipcRenderer.invoke('agentDelete', id),
  agentActive: (id) => ipcRenderer.send('agentActive', id),
  plugins: () => ipcRenderer.invoke('plugins'),
  pluginToggle: (id, on) => ipcRenderer.invoke('pluginToggle', id, on),
  vpnStatus: () => ipcRenderer.invoke('vpnStatus'),
  vpnAdd: (url) => ipcRenderer.invoke('vpnAdd', url),
  vpnRemove: (id) => ipcRenderer.invoke('vpnRemove', id),
  vpnRefresh: (id) => ipcRenderer.invoke('vpnRefresh', id),
  vpnConnect: (id, node) => ipcRenderer.invoke('vpnConnect', id, node),
  vpnDisconnect: () => ipcRenderer.invoke('vpnDisconnect'),
  vpnPrepare: () => ipcRenderer.invoke('vpnPrepare'),
  commands: () => ipcRenderer.invoke('commands'),
  saveCommands: (list) => ipcRenderer.invoke('saveCommands', list),
  action: (name, arg) => ipcRenderer.invoke('action', name, arg),
  custom: (phrase) => ipcRenderer.invoke('custom', phrase),
  window: (a) => ipcRenderer.send('window', a),
  open: (u) => ipcRenderer.send('open', u),
  onCli: (fn) => ipcRenderer.on('cli', (_, m) => fn(m)),
});
