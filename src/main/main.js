const { app, BrowserWindow, Menu, Notification, Tray, clipboard, dialog, ipcMain, nativeImage, nativeTheme, shell } = require('electron');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile, execFileSync } = require('node:child_process');
const { Settings } = require('./settings');
const { Discovery, listNetworks, cleanInterfaces } = require('./discovery');
const { TransferServer, sendFiles, sendText, collectItems, MAX_TEXT_BYTES } = require('./transfer');
const { readClipboard } = require('./clipboard');

const OFFER_TIMEOUT_MS = 60 * 1000;
const SHOW_FALLBACK_MS = 4000;
const CLIP_PREVIEW_WIDTH = 720;
const CLIP_IMAGE_MAX_AGE_MS = 60 * 60 * 1000;
const isMac = process.platform === 'darwin';
const isWindows = process.platform === 'win32';
const isLinux = process.platform === 'linux';
// Transfers listen here, so a firewall rule can name the port; any free one if it's taken.
const TRANSFER_PORT = 47801;

// AIRDROP_PROFILE=b runs a second, independent copy on the same machine (handy for testing).
const profile = process.env.AIRDROP_PROFILE;
if (profile) app.setPath('userData', path.join(app.getPath('appData'), `Air Drop-${profile}`));

// Startup log, so a launch that silently hangs can be diagnosed:
// macOS ~/Library/Logs/Air Drop/main.log, Windows %APPDATA%\Air Drop\logs\main.log,
// Linux ~/.config/Air Drop/logs/main.log.
const logFile = path.join(app.getPath('logs'), 'main.log');
function log(...parts) {
  const line = `[${new Date().toISOString()}] ${parts.join(' ')}`;
  console.log(line);
  try {
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
    fs.appendFileSync(logFile, `${line}\n`);
  } catch {
    // Logging must never take the app down.
  }
}
process.on('uncaughtException', (err) => log('uncaughtException:', err.stack || err));
process.on('unhandledRejection', (err) => log('unhandledRejection:', err?.stack || err));
log(`launch v${app.getVersion()} ${process.platform} ${process.arch} os=${os.release()} electron=${process.versions.electron}`);

let win = null;
let tray = null;
let quitting = false;
let settings;
let discovery;
let server;
const outgoing = new Map(); // local transfer id -> AbortController
const pendingOffers = new Map(); // offer id -> resolve(accepted)

function defaultDeviceName() {
  if (isMac) {
    try {
      return execFileSync('scutil', ['--get', 'ComputerName'], { encoding: 'utf8' }).trim();
    } catch {
      // Fall through to the hostname.
    }
  }
  return os.hostname().replace(/\.local$/, '');
}

// Native translucency: vibrancy on macOS, acrylic on Windows 11 22H2+, solid elsewhere.
function windowMaterial() {
  if (isMac) return 'vibrancy';
  if (isWindows && Number(os.release().split('.')[2]) >= 22621) return 'acrylic';
  return 'none';
}

function emit(event) {
  win?.webContents.send('airdrop:event', event);
}

function showWindow() {
  if (!win) createWindow();
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function notify(body) {
  if (win?.isFocused() || !Notification.isSupported()) return;
  const n = new Notification({ title: 'Air Drop', body, silent: false });
  n.on('click', showWindow);
  n.show();
}

// “IMG_2041.HEIC” for a single file, “3 files” otherwise.
function describeFiles(count, firstName) {
  return count === 1 && firstName ? `“${firstName}”` : `${count} ${count === 1 ? 'file' : 'files'}`;
}

// A copied bitmap (a screenshot, say) has no file behind it, so it becomes a PNG in the temp
// folder and travels like any other file. Older ones are swept out as new ones are made.
function saveClipboardImage(png) {
  const dir = path.join(app.getPath('temp'), 'Air Drop Clipboard');
  fs.mkdirSync(dir, { recursive: true });
  for (const name of fs.readdirSync(dir)) {
    const file = path.join(dir, name);
    try {
      if (Date.now() - fs.statSync(file).mtimeMs > CLIP_IMAGE_MAX_AGE_MS) fs.rmSync(file, { force: true });
    } catch {
      // Still being sent, or already gone.
    }
  }
  const d = new Date();
  const two = (n) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} at ${two(d.getHours())}.${two(d.getMinutes())}.${two(d.getSeconds())}`;
  const file = path.join(dir, `Clipboard ${stamp}.png`);
  fs.writeFileSync(file, png);
  return file;
}

// Everything the "Send to …?" card needs to show what a click is about to send.
async function describeClipboard() {
  const clip = await readClipboard();
  if (clip.kind === 'files') {
    const items = await collectItems(clip.paths);
    const files = items.filter((item) => !item.dir);
    return {
      kind: 'files',
      paths: clip.paths,
      names: clip.paths.map((p) => path.basename(p)),
      fileCount: files.length,
      totalBytes: files.reduce((sum, item) => sum + item.size, 0),
    };
  }
  if (clip.kind === 'image') {
    const image = nativeImage.createFromBuffer(clip.png);
    const { width, height } = image.getSize();
    const file = saveClipboardImage(clip.png);
    const preview = width > CLIP_PREVIEW_WIDTH ? image.resize({ width: CLIP_PREVIEW_WIDTH, quality: 'good' }) : image;
    return {
      kind: 'image',
      paths: [file],
      names: [path.basename(file)],
      fileCount: 1,
      totalBytes: clip.png.length,
      width,
      height,
      preview: preview.toDataURL(),
    };
  }
  if (clip.kind === 'text') {
    return { kind: 'text', text: clip.text, tooLong: Buffer.byteLength(clip.text) > MAX_TEXT_BYTES };
  }
  return { kind: 'empty' };
}

// macOS calls its interfaces en0, en7…; this maps them to the names System Settings shows
// ("Wi-Fi", "USB 10/100/1000 LAN"). Windows already uses friendly names.
function hardwarePortNames() {
  if (!isMac) return Promise.resolve({});
  return new Promise((resolve) => {
    execFile('networksetup', ['-listallhardwareports'], { encoding: 'utf8', timeout: 3000 }, (err, stdout) => {
      const names = {};
      if (!err) {
        for (const [, port, device] of stdout.matchAll(/Hardware Port: (.+)\r?\nDevice: (\S+)/g)) names[device] = port;
      }
      resolve(names);
    });
  });
}

// Linux names an interface after what it is and where it's plugged in: wlp2s0, enp3s0…
const LINUX_INTERFACES = [
  [/^wl/, 'Wi-Fi'],
  [/^(en|eth)/, 'Ethernet'],
  [/^ww/, 'Mobile broadband'],
  [/^tailscale/, 'Tailscale'],
  [/^(docker|br-)/, 'Docker'],
  [/^(virbr|vmnet|vboxnet)/, 'Virtual machines'],
];

function networkLabel(name, ports) {
  if (ports[name]) return ports[name];
  // ZeroTier's adapters are "feth…" on macOS and "zt…" on Linux.
  if (/^(feth|zt)/.test(name)) return 'ZeroTier';
  if (isLinux) {
    const kind = LINUX_INTERFACES.find(([pattern]) => pattern.test(name));
    if (kind) return kind[1];
  }
  // Windows adds the ZeroTier network id: "ZeroTier One [88c5b1f3391e1f6e]".
  return name.replace(/\s*\[[0-9a-f]{16}\]$/i, '');
}

// What the Networks dialog shows: every interface this computer has an address on (plus any
// chosen one that's down right now), and which of them Air Drop is limited to (null: none, it
// uses them all).
async function describeNetworks() {
  const selected = settings.get('interfaces');
  const ports = await hardwarePortNames();
  const byName = new Map();
  for (const network of listNetworks()) {
    if (!byName.has(network.name)) byName.set(network.name, []);
    byName.get(network.name).push(network);
  }
  const interfaces = [...byName].map(([name, networks]) => ({
    name,
    label: networkLabel(name, ports),
    addresses: networks.map((network) => network.address),
    peers: discovery.countOn(networks),
    connected: true,
  }));
  for (const name of selected || []) {
    if (!byName.has(name)) interfaces.push({ name, label: networkLabel(name, ports), addresses: [], peers: 0, connected: false });
  }
  // Two adapters that would read the same get their full names back.
  for (const item of interfaces) {
    if (interfaces.filter((other) => other.label === item.label).length < 2) continue;
    item.unique = item.name.startsWith(item.label) ? item.name : `${item.label} (${item.name})`;
  }
  return { selected, interfaces: interfaces.map(({ unique, ...item }) => ({ ...item, label: unique || item.label })) };
}

// "My devices": the ones the user picked to keep on the radar, by id. The name and platform
// are kept too, so a device that's switched off can still be shown, dimmed.
function cleanDevices(saved) {
  const out = {};
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return out;
  for (const [id, device] of Object.entries(saved)) {
    if (!id || id.length > 128) continue;
    out[id] = { name: String(device?.name || 'Unknown').slice(0, 64), platform: String(device?.platform || '').slice(0, 16) };
  }
  return out;
}

// A device of mine that was renamed is remembered under its new name.
function refreshDevices(peers) {
  const devices = settings.get('devices');
  let changed = false;
  for (const peer of peers) {
    const known = devices[peer.id];
    if (!known || (known.name === peer.name && known.platform === String(peer.platform || ''))) continue;
    devices[peer.id] = cleanDevices({ [peer.id]: peer })[peer.id];
    changed = true;
  }
  if (!changed) return;
  settings.set('devices', devices);
  emit({ type: 'devices', devices });
}

const THEMES = ['system', 'light', 'dark'];

// The minimise / maximise / close buttons that Windows and Linux draw over the page, in the
// title bar's top right corner. Windows lets the acrylic show through behind them; on Linux
// they sit on the colour the window has up there.
function captionButtons(dark) {
  return {
    color: isLinux ? (dark ? '#1e1e20' : '#fbfbfd') : '#00000000',
    symbolColor: dark ? '#ffffff' : '#1d1d1f',
    height: 52,
  };
}

// The window chrome the CSS can't reach: the caption buttons and the solid fallback background.
function applyThemeToWindow() {
  if (!win) return;
  const dark = nativeTheme.shouldUseDarkColors;
  if (isWindows || isLinux) win.setTitleBarOverlay(captionButtons(dark));
  if (windowMaterial() === 'none') win.setBackgroundColor(dark ? '#1c1c1e' : '#f5f5f7');
}

function createWindow() {
  const material = windowMaterial();
  const dark = nativeTheme.shouldUseDarkColors;
  win = new BrowserWindow({
    width: 480,
    height: 660,
    minWidth: 400,
    minHeight: 580,
    title: 'Air Drop',
    show: false,
    icon: path.join(__dirname, '../../build/icon.png'),
    backgroundColor: material === 'none' ? (dark ? '#1c1c1e' : '#f5f5f7') : '#00000000',
    ...(isMac && {
      titleBarStyle: 'hiddenInset',
      trafficLightPosition: { x: 18, y: 20 },
      vibrancy: 'under-window',
      visualEffectState: 'active',
    }),
    ...((isWindows || isLinux) && {
      titleBarStyle: 'hidden',
      titleBarOverlay: captionButtons(dark),
      ...(material === 'acrylic' && { backgroundMaterial: 'acrylic' }),
    }),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
    },
  });
  log(`window created, material=${material}`);
  win.setMenuBarVisibility(false);
  win.loadFile(path.join(__dirname, '../renderer/index.html'), {
    query: { platform: process.platform, material },
  });
  win.once('ready-to-show', () => {
    log('ready-to-show');
    win.show();
  });
  // If the renderer never reports ready (GPU or helper trouble), show the window anyway
  // rather than leaving the app running with nothing on screen.
  setTimeout(() => {
    if (win && !win.isVisible()) {
      log('ready-to-show did not fire, showing window anyway');
      win.show();
    }
  }, SHOW_FALLBACK_MS);
  win.webContents.on('did-finish-load', () => log('renderer loaded'));
  win.webContents.on('did-fail-load', (_e, code, desc) => log('renderer failed to load:', code, desc));
  win.webContents.on('render-process-gone', (_e, details) => log('renderer gone:', JSON.stringify(details)));
  win.webContents.on('console-message', (event) => {
    if (event.level === 'error') log('renderer console:', event.message);
  });

  // Keep running in the background so the other computer can still send files here.
  win.on('close', (event) => {
    if (quitting) return;
    event.preventDefault();
    win.hide();
  });
  win.on('focus', () => win.flashFrame(false));
  win.on('closed', () => {
    win = null;
  });
}

function createTray() {
  // macOS has the Dock icon for this; Windows and Linux need a tray icon once the window is
  // hidden. (On a Linux desktop without a tray, opening Air Drop again brings the window back.)
  if (isMac) return;
  const size = isLinux ? 24 : 16;
  const icon = nativeImage.createFromPath(path.join(__dirname, '../../build/icon.png')).resize({ width: size, height: size });
  try {
    tray = new Tray(icon);
  } catch (err) {
    log('no tray icon:', err.message);
    return;
  }
  tray.setToolTip('Air Drop');
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Open Air Drop', click: showWindow },
      { label: 'Show Received Files', click: () => shell.openPath(settings.get('downloadDir')) },
      { type: 'separator' },
      { label: 'Quit Air Drop', click: () => app.quit() },
    ]),
  );
  tray.on('click', showWindow);
}

// Called by the transfer server for every incoming offer.
function decide(offer) {
  const trusted = settings.get('trusted');
  if (trusted[offer.from.id]) {
    settings.set('trusted', { ...trusted, [offer.from.id]: offer.from.name });
    return Promise.resolve(true);
  }

  if (!win) createWindow();
  emit({ type: 'offer', offer });
  if (!win.isFocused()) {
    win.flashFrame(true);
    notify(`${offer.from.name} would like to share ${describeFiles(offer.fileCount, offer.names[0])}.`);
  }

  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pendingOffers.delete(offer.id);
      emit({ type: 'offer-expired', id: offer.id });
      resolve(false);
    }, OFFER_TIMEOUT_MS);
    pendingOffers.set(offer.id, (accepted) => {
      clearTimeout(timer);
      pendingOffers.delete(offer.id);
      resolve(accepted);
    });
  });
}

function selfInfo() {
  return { id: settings.get('id'), name: settings.get('name'), platform: process.platform };
}

function registerIpc() {
  ipcMain.handle('airdrop:init', async () => ({
    self: selfInfo(),
    peers: discovery.list(),
    downloadDir: settings.get('downloadDir'),
    trustedCount: Object.keys(settings.get('trusted')).length,
    theme: settings.get('theme'),
    networks: await describeNetworks(),
    devices: settings.get('devices'),
  }));

  // Adds a device to "My devices" or takes it out. Its details come from the radar when
  // it's there, otherwise from what the window knows (an offer from it, say).
  ipcMain.handle('airdrop:set-device', (_event, device, added) => {
    const id = String(device?.id || '');
    const devices = { ...settings.get('devices') };
    if (!id) return devices;
    if (added) Object.assign(devices, cleanDevices({ [id]: discovery.get(id) || device }));
    else delete devices[id];
    settings.set('devices', devices);
    return devices;
  });

  ipcMain.handle('airdrop:networks', () => describeNetworks());

  // `names`: the interfaces to stay on, or null (or nothing chosen) for every network.
  ipcMain.handle('airdrop:set-networks', (_event, names) => {
    const interfaces = cleanInterfaces(names);
    settings.set('interfaces', interfaces);
    discovery.setInterfaces(interfaces);
    log('networks:', interfaces ? interfaces.join(', ') : 'all');
    return describeNetworks();
  });

  // The page's prefers-color-scheme, vibrancy and acrylic all follow nativeTheme.themeSource.
  ipcMain.handle('airdrop:set-theme', (_event, theme) => {
    if (!THEMES.includes(theme)) return settings.get('theme');
    settings.set('theme', theme);
    nativeTheme.themeSource = theme;
    return theme;
  });

  ipcMain.handle('airdrop:send', (_event, peerId, paths) => {
    const peer = discovery.get(peerId);
    if (!peer) throw new Error('This device is no longer online.');
    const id = crypto.randomUUID();
    const controller = new AbortController();
    outgoing.set(id, controller);
    sendFiles({
      peer,
      from: selfInfo(),
      paths,
      signal: controller.signal,
      onProgress: (progress) => {
        discovery.touch(peerId);
        emit({ type: 'send-progress', id, peerId, ...progress });
      },
    })
      .then((result) => emit({ type: 'send-done', id, peerId, ...result }))
      .catch((err) =>
        emit({
          type: 'send-failed',
          id,
          peerId,
          declined: err.code === 'DECLINED',
          cancelled: controller.signal.aborted,
          error: err.message,
        }),
      )
      .finally(() => outgoing.delete(id));
    return id;
  });

  // What a click on a device would send right now. `peek` only answers with the kind, cheaply.
  ipcMain.handle('airdrop:clipboard', async (_event, peek) => {
    try {
      return peek ? { kind: (await readClipboard({ peek: true })).kind } : await describeClipboard();
    } catch (err) {
      log('clipboard read failed:', err.message);
      return { kind: 'empty' };
    }
  });

  ipcMain.handle('airdrop:send-text', (_event, peerId, text) => {
    const peer = discovery.get(peerId);
    if (!peer) throw new Error('This device is no longer online.');
    if (typeof text !== 'string' || !text.trim()) throw new Error('Nothing to send');
    const id = crypto.randomUUID();
    const controller = new AbortController();
    outgoing.set(id, controller);
    const total = Buffer.byteLength(text);
    emit({ type: 'send-progress', id, peerId, stage: 'waiting', sent: 0, total });
    sendText({ peer, from: selfInfo(), text, signal: controller.signal })
      .then(() => {
        discovery.touch(peerId);
        emit({ type: 'send-done', id, peerId, fileCount: 0, total });
      })
      .catch((err) =>
        emit({ type: 'send-failed', id, peerId, declined: false, cancelled: controller.signal.aborted, error: err.message }),
      )
      .finally(() => outgoing.delete(id));
    return id;
  });

  ipcMain.handle('airdrop:copy-text', async (_event, text) => {
    if (typeof text === 'string') await clipboard.writeText(text);
  });

  // Text from another device is untrusted: only plain web links may be opened.
  ipcMain.handle('airdrop:open-link', (_event, link) => {
    try {
      const url = new URL(String(link));
      if (url.protocol === 'http:' || url.protocol === 'https:') shell.openExternal(url.href);
    } catch {
      // Not a link.
    }
  });

  ipcMain.handle('airdrop:cancel', (_event, id) => outgoing.get(id)?.abort());

  ipcMain.handle('airdrop:offer-reply', (_event, id, accepted, trust) => {
    const resolve = pendingOffers.get(id);
    if (!resolve) return;
    win?.flashFrame(false);
    if (accepted && trust?.id) {
      settings.set('trusted', { ...settings.get('trusted'), [trust.id]: trust.name });
    }
    resolve(Boolean(accepted));
  });

  ipcMain.handle('airdrop:pick', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog(win, {
      title: 'Choose Files to Send',
      buttonLabel: 'Send',
      // Windows can't mix files and folders in one dialog; macOS can.
      properties: ['openFile', 'multiSelections', ...(isMac ? ['openDirectory'] : [])],
    });
    return canceled ? [] : filePaths;
  });

  ipcMain.handle('airdrop:reveal', (_event, target) => {
    const root = settings.get('downloadDir');
    if (typeof target === 'string' && path.resolve(target).startsWith(root)) shell.showItemInFolder(target);
  });

  ipcMain.handle('airdrop:open-downloads', () => shell.openPath(settings.get('downloadDir')));

  ipcMain.handle('airdrop:choose-download-dir', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog(win, {
      title: 'Choose Where to Save Received Files',
      buttonLabel: 'Choose',
      defaultPath: settings.get('downloadDir'),
      properties: ['openDirectory', 'createDirectory'],
    });
    if (!canceled && filePaths[0]) settings.set('downloadDir', filePaths[0]);
    return settings.get('downloadDir');
  });

  ipcMain.handle('airdrop:rename', (_event, name) => {
    const clean = String(name || '').trim().slice(0, 40);
    if (clean) {
      settings.set('name', clean);
      discovery.update({ name: clean });
    }
    return settings.get('name');
  });

  ipcMain.handle('airdrop:forget-trusted', () => {
    settings.set('trusted', {});
    return 0;
  });
}

async function start() {
  log('app ready');
  settings = new Settings(app.getPath('userData'), {
    name: defaultDeviceName() + (profile ? ` (${profile})` : ''),
    downloadDir: path.join(app.getPath('downloads'), 'Air Drop'),
    theme: 'system',
    interfaces: null,
    devices: {},
  });
  if (!THEMES.includes(settings.get('theme'))) settings.set('theme', 'system');
  settings.set('interfaces', cleanInterfaces(settings.get('interfaces')));
  settings.set('devices', cleanDevices(settings.get('devices')));
  nativeTheme.themeSource = settings.get('theme');
  nativeTheme.on('updated', applyThemeToWindow);

  server = new TransferServer({
    decide,
    downloadDir: () => settings.get('downloadDir'),
    // Devices on a network Air Drop was switched off for can't reach it either.
    allow: (address) => !discovery || discovery.allows(address),
  });
  // The usual port can be taken by a second copy on this machine, or reserved by the system.
  const port = await server.start(TRANSFER_PORT).catch(() => server.start());
  log(`transfer server on port ${port}`);
  server.on('start', (e) => {
    discovery.touch(e.from.id);
    emit({ type: 'receive-start', ...e });
  });
  server.on('progress', (e) => {
    discovery.touch(e.from.id);
    emit({ type: 'receive-progress', ...e });
  });
  server.on('failed', (e) => emit({ type: 'receive-failed', ...e }));
  server.on('done', (e) => {
    emit({ type: 'receive-done', ...e });
    notify(`${e.from.name} sent you ${describeFiles(e.fileCount, path.basename(e.paths[0]))}.`);
  });

  server.on('message', (e) => {
    discovery.touch(e.from.id);
    if (!win) createWindow();
    emit({ type: 'message', id: e.id, from: e.from, text: e.text, at: Date.now() });
    if (!win.isFocused()) win.flashFrame(true);
    const line = e.text.trim().replace(/\s+/g, ' ');
    notify(`${e.from.name}: ${line.length > 120 ? `${line.slice(0, 120)}…` : line}`);
  });

  discovery = new Discovery({ ...selfInfo(), port }, { interfaces: settings.get('interfaces') });
  discovery.on('change', (peers) => {
    refreshDevices(peers);
    emit({ type: 'peers', peers });
  });
  discovery.on('error', (err) => log('discovery error:', err.message));
  discovery.start();
  log('discovery started on', settings.get('interfaces')?.join(', ') || 'all networks');

  registerIpc();
  createWindow();
  createTray();
}

if (!profile && !app.requestSingleInstanceLock()) {
  log('another Air Drop is already running; handing over to it');
  app.quit();
} else {
  app.on('second-instance', showWindow);
  app.on('child-process-gone', (_e, details) => log('child process gone:', JSON.stringify(details)));
  app.whenReady()
    .then(start)
    .catch((err) => {
      log('startup failed:', err.stack || err);
      dialog.showErrorBox('Air Drop couldn’t start', String(err.stack || err));
      app.exit(1);
    });
  app.on('activate', showWindow);
  app.on('before-quit', () => {
    quitting = true;
    discovery?.stop();
    server?.stop();
  });
  // The window only hides on close, so this fires on real quits (or if it ever crashes).
  app.on('window-all-closed', () => {
    if (!isMac) app.quit();
  });
}
