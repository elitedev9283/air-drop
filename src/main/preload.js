const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('airdrop', {
  init: () => ipcRenderer.invoke('airdrop:init'),
  send: (peerId, paths) => ipcRenderer.invoke('airdrop:send', peerId, paths),
  readClipboard: () => ipcRenderer.invoke('airdrop:clipboard', false),
  peekClipboard: () => ipcRenderer.invoke('airdrop:clipboard', true),
  sendText: (peerId, text) => ipcRenderer.invoke('airdrop:send-text', peerId, text),
  copyText: (text) => ipcRenderer.invoke('airdrop:copy-text', text),
  openLink: (url) => ipcRenderer.invoke('airdrop:open-link', url),
  cancel: (id) => ipcRenderer.invoke('airdrop:cancel', id),
  replyToOffer: (id, accepted, trust) => ipcRenderer.invoke('airdrop:offer-reply', id, accepted, trust),
  pick: () => ipcRenderer.invoke('airdrop:pick'),
  reveal: (target) => ipcRenderer.invoke('airdrop:reveal', target),
  openDownloads: () => ipcRenderer.invoke('airdrop:open-downloads'),
  chooseDownloadDir: () => ipcRenderer.invoke('airdrop:choose-download-dir'),
  rename: (name) => ipcRenderer.invoke('airdrop:rename', name),
  forgetTrusted: () => ipcRenderer.invoke('airdrop:forget-trusted'),
  setTheme: (theme) => ipcRenderer.invoke('airdrop:set-theme', theme),
  networks: () => ipcRenderer.invoke('airdrop:networks'),
  setNetworks: (names) => ipcRenderer.invoke('airdrop:set-networks', names),
  setDevice: (device, added) => ipcRenderer.invoke('airdrop:set-device', device, added),
  // Dropped File objects no longer carry .path; Electron resolves it here.
  pathForFile: (file) => webUtils.getPathForFile(file),
  onEvent: (callback) => {
    const listener = (_event, data) => callback(data);
    ipcRenderer.on('airdrop:event', listener);
    return () => ipcRenderer.off('airdrop:event', listener);
  },
});
