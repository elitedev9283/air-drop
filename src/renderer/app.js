const api = window.airdrop;
const fx = window.airdropFx;
const params = new URLSearchParams(location.search);
document.body.classList.add(`platform-${params.get('platform') || 'web'}`, `material-${params.get('material') || 'none'}`);

const $ = (id) => document.getElementById(id);
const els = {
  stage: $('stage'),
  peers: $('peers'),
  me: $('me'),
  meAvatar: $('meAvatar'),
  meName: $('meName'),
  meNameInput: $('meNameInput'),
  meCaption: $('meCaption'),
  hint: $('hint'),
  hintTitle: $('hintTitle'),
  hintSub: $('hintSub'),
  sheets: $('sheets'),
  openDownloads: $('openDownloads'),
  changeDir: $('changeDir'),
  forgetTrusted: $('forgetTrusted'),
  themeSwitch: $('themeSwitch'),
  networks: $('networks'),
  viewSwitch: $('viewSwitch'),
  othersCount: $('othersCount'),
  settingsModal: $('settingsModal'),
  trustedDot: $('trustedDot'),
  dropLabel: $('dropLabel'),
  modal: $('modal'),
};

const RING_LENGTH = 295.31; // 2π·47, matches the ring's circle radius
const FLY_MS = 760;
const CONFIRM_PREVIEW_CHARS = 600;
const MAX_WAITING_MESSAGES = 20;

const glyphs = {
  // The Apple logo, drawn on Apple's own graphite tile.
  darwin:
    '<svg class="logo apple" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014-2.117 3.675-.546 9.103 1.519 12.09 1.013 1.454 2.208 3.09 3.792 3.039 1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857-.026-3.04 2.48-4.494 2.597-4.559-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052-2.662.805-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.559-1.701"/></svg>',
  // The Windows 11 logo: four equal panes.
  win32:
    '<svg class="logo windows" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M2 2h9.5v9.5H2zm10.5 0H22v9.5h-9.5zM2 12.5h9.5V22H2zm10.5 0H22V22h-9.5z"/></svg>',
  // A shell prompt: the sign of a Linux machine.
  linux:
    '<svg class="logo prompt" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5.5 7.5 5.5 4.5-5.5 4.5M13.5 17h5.5"/></svg>',
  other:
    '<svg class="logo generic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><rect x="3" y="4" width="18" height="12.5" rx="1.8"/><path d="M9.5 20h5M12 16.5V20"/></svg>',
  // A sheet of text, for the chip that flies when text is sent.
  textTile:
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><path d="M3.5 4.5h9M3.5 8h9M3.5 11.5h5.5"/></svg>',
  check:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>',
  plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><path d="M12 5.5v13M5.5 12h13"/></svg>',
};

const platformClass = (platform) => (['darwin', 'win32', 'linux'].includes(platform) ? platform : 'other');
const glyphFor = (platform) => glyphs[platformClass(platform)];

const state = {
  self: null,
  peers: new Map(), // id -> peer: every device that's around
  devices: new Map(), // id -> { name, platform }: "My devices", around or not
  view: 'everyone', // which of them the radar shows: 'mine' | 'everyone'
  asking: new Map(), // offer id -> the peer whose offer is waiting for an answer
  activity: new Map(), // peerId -> { dir: 'out' | 'in', id, stage, sent, total, result }
  downloadDir: '',
  trustedCount: 0,
  dropTarget: null,
  clipKind: 'empty', // what a click on a device would send: 'files' | 'image' | 'text' | 'empty'
  // `selected`: names of the interfaces Air Drop is limited to, or null when it uses them all.
  networks: { selected: null, interfaces: [] },
};

// ---------- formatting ----------

const number = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 });
const plural = new Intl.PluralRules('en-US');
const listing = new Intl.ListFormat('en-US', { type: 'conjunction' });

// Base 1000, like Finder and the rest of Apple's software.
function formatBytes(bytes) {
  if (bytes < 1000) return `${bytes} ${plural.select(bytes) === 'one' ? 'byte' : 'bytes'}`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1000;
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit++;
  }
  return `${number.format(value)} ${units[unit]}`;
}

const pluralize = (n, one, other) => `${n} ${plural.select(n) === 'one' ? one : other}`;
const files = (n) => pluralize(n, 'file', 'files');
const characters = (n) => `${number.format(n)} ${plural.select(n) === 'one' ? 'character' : 'characters'}`;
const percent = (sent, total) => (total ? Math.floor((sent / total) * 100) : 100);

function shortPath(dir) {
  const parts = dir.split(/[\\/]/).filter(Boolean);
  return parts.slice(-2).join(' › ');
}

function el(tag, className, html) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (html != null) node.innerHTML = html;
  return node;
}

function text(tag, className, value) {
  const node = el(tag, className);
  node.textContent = value;
  return node;
}

function centerOf(node) {
  const box = node.getBoundingClientRect();
  return { x: box.left + box.width / 2, y: box.top + box.height / 2, r: box.width / 2 };
}

// ---------- radar layout ----------

function stageGeometry() {
  // Layout boxes, not getBoundingClientRect: the burst briefly scales the stage, and peers
  // must settle where the untransformed stage puts them.
  const width = els.stage.clientWidth;
  const stageTop = els.stage.offsetTop;
  const stageHeight = els.stage.clientHeight;
  // Cards at the bottom push the radar up instead of covering it.
  const sheetsTop = els.sheets.children.length ? els.sheets.offsetTop : stageTop + stageHeight;
  const height = Math.min(stageHeight, sheetsTop - stageTop - 12);
  const cy = Math.max(170, height * 0.6);
  // An ellipse: side peers must stay inside the window, peers above can go further out.
  const rx = Math.max(110, Math.min(width / 2 - 64, 200));
  // The top of the stage is kept clear for the My devices / Everyone switch.
  const ry = Math.max(120, Math.min(cy - 84, 200));
  return { width, height, cx: width / 2, cy, rx, ry };
}

// Few peers sit on the upper arc (like AirDrop's "above you" layout). A few more wrap a
// little way down the sides, staying clear of the hint under this device; many fill the circle.
function anglesFor(count) {
  if (count === 1) return [-90];
  if (count <= 3) return Array.from({ length: count }, (_, i) => -150 + (120 / (count - 1)) * i);
  if (count <= 6) return Array.from({ length: count }, (_, i) => -200 + (220 / (count - 1)) * i);
  return Array.from({ length: count }, (_, i) => -90 + (360 / count) * i);
}

function layout() {
  const { cx, cy, rx, ry } = stageGeometry();
  els.stage.style.setProperty('--cy', `${cy}px`);
  const nodes = [...els.peers.querySelectorAll('.peer:not(.leave)')];
  anglesFor(nodes.length).forEach((deg, i) => {
    const rad = (deg * Math.PI) / 180;
    nodes[i].style.left = `${cx + Math.cos(rad) * rx}px`;
    nodes[i].style.top = `${cy + Math.sin(rad) * ry}px`;
  });
}

// ---------- peers ----------

const isMine = (id) => state.devices.has(id);

// A device that isn't one of mine still joins them on the radar while something is going
// on with it: it's asking to send files, or a transfer with it is under way.
function engaged(id) {
  return state.activity.has(id) || [...state.asking.values()].includes(id);
}

// What the radar shows. "My devices" are the ones the user ticked, there even when they're
// switched off (dimmed); "Everyone" adds every other device that's around.
function shownPeers() {
  const around = [...state.peers.values()];
  const away = [...state.devices].filter(([id]) => !state.peers.has(id)).map(([id, device]) => ({ id, ...device, offline: true }));
  if (state.view === 'everyone') return [...around, ...away];
  return [...around.filter((peer) => isMine(peer.id) || engaged(peer.id)), ...away];
}

// The devices on the radar that something can be sent to right now.
const reachable = () => shownPeers().filter((peer) => !peer.offline);

// Ignores nodes still playing their leave animation: those are about to be removed.
function peerNode(id) {
  return els.peers.querySelector(`.peer:not(.leave)[data-id="${CSS.escape(id)}"]`);
}

const peerAvatar = (id) => peerNode(id)?.querySelector('.avatar');

function createPeerNode(peer) {
  const node = el('button', 'peer enter');
  node.dataset.id = peer.id;
  node.innerHTML = `
    <div class="tile">
      <span class="aura"></span>
      <svg class="ring" viewBox="0 0 100 100"><circle class="track" cx="50" cy="50" r="47"/><circle class="bar" cx="50" cy="50" r="47"/></svg>
      <div class="avatar ${platformClass(peer.platform)}">${glyphFor(peer.platform)}</div>
      <span class="badge">${glyphs.check}</span>
      <span class="pin" role="checkbox" tabindex="-1"><i class="pin-off">${glyphs.plus}</i><i class="pin-on">${glyphs.check}</i></span>
    </div>`;
  node.append(text('div', 'name', peer.name), el('div', 'status'));
  node.addEventListener('animationend', (e) => e.target === node && node.classList.remove('enter'));
  node.addEventListener('click', () => onPeerClick(peer.id));

  // The tick sits inside the device's button, so it handles its own clicks and keys.
  const pin = node.querySelector('.pin');
  const toggle = (e) => {
    e.preventDefault();
    e.stopPropagation();
    const now = state.peers.get(peer.id) || { id: peer.id, ...state.devices.get(peer.id) };
    setDevice(now, !isMine(peer.id));
  };
  pin.addEventListener('click', toggle);
  pin.addEventListener('keydown', (e) => (e.key === ' ' || e.key === 'Enter') && toggle(e));
  pin.addEventListener('keyup', (e) => {
    // Or the Space would go on to press the device's button.
    e.preventDefault();
    e.stopPropagation();
  });
  return node;
}

function renderPeers() {
  const seen = new Set();
  const everyone = state.view === 'everyone';
  for (const peer of shownPeers()) {
    seen.add(peer.id);
    let node = peerNode(peer.id);
    if (!node) {
      // A beacon lost on Wi-Fi can make a device drop out and come straight back. If its leave
      // animation is still running, bring that node back instead of letting it be removed.
      node = els.peers.querySelector(`.peer.leave[data-id="${CSS.escape(peer.id)}"]`);
      if (node) {
        node.classList.remove('leave');
        node.classList.add('enter');
      } else {
        node = createPeerNode(peer);
        els.peers.append(node);
      }
    }
    node.querySelector('.name').textContent = peer.name;
    node.title = peer.offline ? `${peer.name} isn’t nearby right now` : `${peer.name} — ${peer.address}`;
    node.classList.toggle('offline', Boolean(peer.offline));
    // Once some devices are mine, the rest of "Everyone" steps back so mine stand out.
    node.classList.toggle('other', everyone && state.devices.size > 0 && !isMine(peer.id));
    const pin = node.querySelector('.pin');
    pin.setAttribute('aria-checked', String(isMine(peer.id)));
    pin.title = isMine(peer.id) ? 'Remove from My devices' : 'Add to My devices';
    pin.setAttribute('aria-label', pin.title);
    pin.tabIndex = everyone ? 0 : -1;
    renderActivity(peer.id);
  }
  for (const node of els.peers.querySelectorAll('.peer:not(.leave)')) {
    if (seen.has(node.dataset.id)) continue;
    node.classList.add('leave');
    node.addEventListener('animationend', (e) => e.target === node && node.classList.contains('leave') && node.remove());
  }
  // "Everyone" counts the devices around that "My devices" is leaving out.
  const others = state.view === 'mine' ? state.peers.size - reachable().length : 0;
  els.othersCount.hidden = others === 0;
  els.othersCount.textContent = others || '';
  layout();
  renderHint();
}

function renderHint() {
  const mine = state.view === 'mine';
  const count = reachable().length;
  const others = state.peers.size - count;
  const only = chosenNetworks();
  const where = only.length === 0 ? '' : `Only looking on ${only.length === 1 ? only[0] : `${only.length} networks`}. `;
  els.hint.classList.toggle('searching', count === 0 && !(mine && state.devices.size === 0));
  if (count > 0) {
    els.hintTitle.textContent = 'Drag files onto a device to send them';
    // Until a device has been ticked, say what the ticks are for.
    if (!mine && state.devices.size === 0) els.hintSub.textContent = 'Tick the devices you use to keep them in My devices.';
    else {
      els.hintSub.textContent =
        {
          files: 'Or click a device to send the files you copied.',
          image: 'Or click a device to send the image you copied.',
          text: 'Or click a device to send the text you copied.',
        }[state.clipKind] || 'Or click a device to choose files.';
    }
  } else if (mine && state.devices.size === 0) {
    els.hintTitle.textContent = 'No devices added yet';
    els.hintSub.textContent = 'Switch to Everyone and tick the devices you use.';
  } else if (mine) {
    els.hintTitle.textContent = 'Looking for your devices';
    if (others > 0) els.hintSub.textContent = `${pluralize(others, 'other device is', 'other devices are')} nearby. Switch to Everyone to see ${others === 1 ? 'it' : 'them'}.`;
    else els.hintSub.textContent = `${where}Open Air Drop on one of your devices.`;
  } else {
    els.hintTitle.textContent = 'Looking for nearby devices';
    els.hintSub.textContent = where ? `${where}Open Air Drop on another computer there.` : 'Open Air Drop on another computer on the same Wi‑Fi network.';
  }
}

function renderActivity(peerId) {
  const node = peerNode(peerId);
  if (!node) return;
  const act = state.activity.get(peerId);
  const status = node.querySelector('.status');
  const bar = node.querySelector('.ring .bar');
  status.className = 'status';
  node.classList.remove('busy', 'waiting', 'success', 'cancellable');
  bar.style.strokeDashoffset = RING_LENGTH;

  if (!act) {
    status.textContent = node.classList.contains('offline') ? 'Offline' : '';
    return;
  }
  if (act.result === 'done') {
    node.classList.add('success');
    status.classList.add('green');
    status.textContent = act.dir === 'out' ? 'Sent' : 'Received';
  } else if (act.result === 'declined') {
    status.classList.add('red');
    status.textContent = 'Declined';
  } else if (act.result === 'failed') {
    status.classList.add('red');
    status.textContent = 'Failed';
  } else if (act.stage === 'waiting') {
    node.classList.add('busy', 'waiting', 'cancellable');
    status.textContent = 'Waiting…';
  } else {
    node.classList.add('busy');
    if (act.dir === 'out') node.classList.add('cancellable');
    status.classList.add('blue');
    const p = percent(act.sent, act.total);
    status.textContent = `${act.dir === 'out' ? 'Sending' : 'Receiving'} · ${p}%`;
    bar.style.strokeDashoffset = RING_LENGTH * (1 - p / 100);
  }
}

function setActivity(peerId, act) {
  clearTimeout(state.activity.get(peerId)?.timer);
  if (act) state.activity.set(peerId, act);
  else state.activity.delete(peerId);
  // A device that isn't one of mine comes onto the radar for the transfer and leaves after.
  if (state.view === 'mine' && !isMine(peerId)) renderPeers();
  else renderActivity(peerId);
}

// A finished state (sent / declined / failed) lingers for a moment, then clears.
function settleActivity(peerId, result, dir) {
  const act = { ...(state.activity.get(peerId) || {}), dir, result };
  setActivity(peerId, act);
  act.timer = setTimeout(() => {
    if (state.activity.get(peerId) === act) setActivity(peerId, null);
  }, 3500);
}

function busy(peerId) {
  const act = state.activity.get(peerId);
  return act && !act.result;
}

async function onPeerClick(peerId) {
  if (!state.peers.has(peerId)) {
    toast(`${state.devices.get(peerId)?.name || 'That device'} isn’t nearby right now.`);
    return;
  }
  const act = state.activity.get(peerId);
  if (act && !act.result && act.dir === 'out') {
    api.cancel(act.id);
    return;
  }
  if (busy(peerId) || reading) return;
  if (confirming?.peerId === peerId) {
    nudge(confirming.sheet);
    return;
  }
  // The clipboard decides what a click sends: copied files, a copied image, or copied text.
  // With nothing useful on it, the click opens the file picker as it always has.
  reading = true;
  let clip;
  try {
    clip = await api.readClipboard();
  } catch {
    clip = { kind: 'empty' };
  } finally {
    reading = false;
  }
  setClipKind(clip.kind);
  if (!state.peers.has(peerId)) return;
  if (clip.kind === 'empty') pickAndSend(peerId);
  else if (clip.tooLong) toast('That text is too long to send (1 MB at most).');
  else showSendConfirm(peerId, clip);
}

async function pickAndSend(peerId) {
  const paths = await api.pick();
  if (!paths.length || busy(peerId)) return;
  await fly(fileChip(paths), centerOf(els.meAvatar), peerAvatar(peerId), { burst: true });
  send(peerId, paths);
}

// `text` sends a piece of text instead of the files in `paths`.
async function send(peerId, paths, text) {
  setActivity(peerId, { dir: 'out', stage: 'waiting', sent: 0, total: 0 });
  try {
    const id = await (text == null ? api.send(peerId, paths) : api.sendText(peerId, text));
    const act = state.activity.get(peerId);
    if (act && !act.result) act.id = act.id || id;
  } catch (err) {
    settleActivity(peerId, 'failed', 'out');
    toast(err.message.replace(/^.*Error: /, ''));
  }
}

// ---------- the "drop" ----------

function baseName(p) {
  return p.split(/[\\/]/).filter(Boolean).pop() || p;
}

function extLabel(name) {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1, dot + 4).toUpperCase() : '';
}

// The burst: light blooms from the avatar and washes over the window, and everything on
// the radar gives a little as the wave passes through it.
function burstAt(x, y) {
  fx.burst(x, y);
  if (fx.reduced()) return;
  els.stage.style.transformOrigin = `${x - els.stage.offsetLeft}px ${y - els.stage.offsetTop}px`;
  els.stage.animate(
    [{ scale: '1' }, { scale: '0.988', offset: 0.12 }, { scale: '1.01', offset: 0.4 }, { scale: '0.998', offset: 0.72 }, { scale: '1' }],
    { duration: 1150, easing: 'ease-in-out' },
  );
  for (const node of els.stage.querySelectorAll('.peer:not(.leave), .me')) {
    const c = centerOf(node.querySelector('.avatar'));
    const dx = c.x - x;
    const dy = c.y - y;
    const dist = Math.hypot(dx, dy);
    if (dist < 24) {
      node.animate([{ scale: '1' }, { scale: '1.07', offset: 0.3 }, { scale: '0.98', offset: 0.65 }, { scale: '1' }], {
        duration: 650,
        easing: 'ease-out',
      });
      continue;
    }
    const push = Math.max(4, 12 - dist / 50);
    const ux = (dx / dist) * push;
    const uy = (dy / dist) * push;
    node.animate(
      [
        { translate: '0 0', scale: '1' },
        { translate: `${ux}px ${uy}px`, scale: '1.04', offset: 0.28 },
        { translate: `${-ux * 0.35}px ${-uy * 0.35}px`, scale: '0.99', offset: 0.62 },
        { translate: '0 0', scale: '1' },
      ],
      { duration: 760, delay: Math.max(0, fx.arrival(x, y, dist) - 80), easing: 'ease-out' },
    );
  }
}

function burstFrom(avatar) {
  if (!avatar) return;
  const c = centerOf(avatar);
  burstAt(c.x, c.y);
}

function gulp(avatar) {
  avatar.classList.remove('gulp');
  void avatar.offsetWidth; // restart the animation
  avatar.classList.add('gulp');
}

// What the flying card shows: the file's extension (or how many files) and a name…
function fileChip(paths) {
  const name = baseName(paths[0]);
  const tile = text('div', 'file', paths.length > 1 ? paths.length : extLabel(name));
  return { tile, label: paths.length > 1 ? `${name} and ${paths.length - 1} more` : name };
}

// …or, for text, a little sheet of lines and how the text begins.
function textChip(value) {
  return { tile: el('div', 'file text', glyphs.textTile), label: snippet(value, 26) };
}

function snippet(value, max) {
  const line = value.trim().replace(/\s+/g, ' ');
  return line.length > max ? `${line.slice(0, max).trimEnd()}…` : line;
}

// A little card flies from `from` to the target avatar along an arc, trailing light,
// and the avatar "gulps" it. With `burst`, the drop fires as it lands.
function fly(chip, from, targetAvatar, { burst = false } = {}) {
  if (!targetAvatar) return Promise.resolve();
  const flyer = el('div', 'flyer');
  flyer.append(chip.tile, text('span', '', chip.label));
  document.body.append(flyer);

  const box = flyer.getBoundingClientRect();
  const to = centerOf(targetAvatar);
  const land = () => {
    flyer.remove();
    // The peer may have left mid-flight; a detached avatar would burst from the corner.
    if (!targetAvatar.isConnected) return;
    gulp(targetAvatar);
    if (burst) burstFrom(targetAvatar);
  };

  if (fx.reduced()) {
    const x = to.x - box.width / 2;
    const y = to.y - box.height / 2 - 40;
    const anim = flyer.animate(
      [
        { transform: `translate(${x}px, ${y}px)`, opacity: 0 },
        { transform: `translate(${x}px, ${y}px)`, opacity: 1, offset: 0.3 },
        { transform: `translate(${x}px, ${y}px)`, opacity: 0 },
      ],
      { duration: 600, fill: 'forwards' },
    );
    return new Promise((resolve) => {
      anim.onfinish = () => {
        land();
        resolve();
      };
    });
  }

  const x0 = from.x;
  const y0 = from.y;
  const x1 = to.x;
  const y1 = to.y;
  const lift = Math.min(140, 60 + Math.abs(x1 - x0) * 0.4);
  const ctrlX = (x0 + x1) / 2;
  const ctrlY = Math.min(y0, y1) - lift;
  const ease = (t) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);
  // Centre of the chip at time t (0..1), shared by the chip and its trail.
  const at = (t) => {
    const e = ease(t);
    return {
      x: (1 - e) ** 2 * x0 + 2 * (1 - e) * e * ctrlX + e ** 2 * x1,
      y: (1 - e) ** 2 * y0 + 2 * (1 - e) * e * ctrlY + e ** 2 * y1,
    };
  };

  const frames = [];
  const steps = 20;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const p = at(t);
    const scale = 1 - 0.72 * ease(t) ** 1.6;
    frames.push({
      transform: `translate(${p.x - box.width / 2}px, ${p.y - box.height / 2}px) scale(${scale})`,
      opacity: t > 0.86 ? (1 - t) / 0.14 : 1,
    });
  }

  fx.trail(at, FLY_MS);
  return new Promise((resolve) => {
    const anim = flyer.animate(frames, { duration: FLY_MS, easing: 'linear', fill: 'forwards' });
    anim.onfinish = () => {
      land();
      resolve();
    };
  });
}

// ---------- drag & drop ----------

let dragDepth = 0;
const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');

// With one device on the radar there's no need to aim: a drop anywhere goes to it.
function soleTarget() {
  const around = reachable();
  return around.length === 1 ? around[0].id : null;
}

function updateDropLabel() {
  const target = state.dropTarget || soleTarget();
  if (reachable().length === 0) els.dropLabel.textContent = state.view === 'mine' && state.devices.size ? 'None of your devices are nearby' : 'No devices nearby';
  else if (target) els.dropLabel.textContent = `Release to send to ${state.peers.get(target)?.name}`;
  else els.dropLabel.textContent = 'Drop onto a device';
}

// While dragging, a beam of light joins this device to wherever the files will go.
function updateBridge() {
  const target = document.body.classList.contains('dragging') ? state.dropTarget || soleTarget() : null;
  if (!target || busy(target)) {
    fx.bridge(null);
    return;
  }
  fx.bridge(() => {
    const avatar = peerAvatar(target);
    if (!avatar) return null;
    const box = avatar.closest('.peer').getBoundingClientRect();
    return { a: centerOf(els.meAvatar), b: { ...centerOf(avatar), box } };
  });
}

function setDropTarget(id) {
  if (state.dropTarget === id) return;
  if (state.dropTarget) {
    const old = peerNode(state.dropTarget);
    old?.classList.remove('target');
    old?.querySelector('.tile').style.removeProperty('translate');
  }
  state.dropTarget = id;
  if (id) peerNode(id)?.classList.add('target');
  updateDropLabel();
  updateBridge();
}

// The hovered device leans a little towards the pointer, as if magnetised.
function magnetize(id, e) {
  const tile = peerNode(id)?.querySelector('.tile');
  if (!tile || fx.reduced()) return;
  const c = centerOf(tile);
  const dx = Math.max(-10, Math.min(10, (e.clientX - c.x) * 0.22));
  const dy = Math.max(-10, Math.min(10, (e.clientY - c.y) * 0.22));
  tile.style.translate = `${dx}px ${dy}px`;
}

function endDrag() {
  dragDepth = 0;
  document.body.classList.remove('dragging');
  setDropTarget(null);
  updateBridge();
}

window.addEventListener('dragenter', (e) => {
  if (!hasFiles(e) || showing || networksDialog) return;
  e.preventDefault();
  if (dragDepth++ === 0) {
    document.body.classList.add('dragging');
    updateDropLabel();
    updateBridge();
  }
});

window.addEventListener('dragover', (e) => {
  e.preventDefault();
  if (!hasFiles(e)) return;
  const peer = document.elementFromPoint(e.clientX, e.clientY)?.closest('.peer:not(.leave):not(.offline)');
  const id = peer?.dataset.id || null;
  e.dataTransfer.dropEffect = id || soleTarget() ? 'copy' : 'none';
  setDropTarget(id && !busy(id) ? id : null);
  if (state.dropTarget) magnetize(state.dropTarget, e);
});

window.addEventListener('dragleave', (e) => {
  if (!hasFiles(e)) return;
  if (--dragDepth <= 0) endDrag();
});

window.addEventListener('drop', (e) => {
  e.preventDefault();
  const target = state.dropTarget || soleTarget();
  endDrag();
  if (showing || networksDialog) return;
  const paths = [...(e.dataTransfer?.files || [])].map((file) => api.pathForFile(file)).filter(Boolean);
  if (!paths.length) return;
  if (!target) {
    toast(reachable().length ? 'Drop the files right onto a device.' : 'There are no devices nearby to send to.');
    return;
  }
  if (busy(target)) {
    toast('Wait for the current transfer to finish.');
    return;
  }
  if (confirming?.peerId === target) closeConfirm();
  fly(fileChip(paths), { x: e.clientX, y: e.clientY }, peerAvatar(target), { burst: true }).then(() => send(target, paths));
});

// ---------- sheets: incoming offers and progress ----------

function sheetHead(from, title, sub) {
  const head = el('div', 'sheet-head');
  head.append(el('div', `avatar ${platformClass(from.platform)}`, glyphFor(from.platform)));
  const body = el('div', 'sheet-text');
  body.append(text('div', 'sheet-title', title));
  const subNode = text('div', 'sheet-sub', sub);
  body.append(subNode);
  head.append(body);
  return { head, subNode };
}

function closeSheet(sheet) {
  if (!sheet.isConnected || sheet.classList.contains('out')) return;
  sheet.classList.add('out');
  sheet.addEventListener('animationend', () => {
    sheet.remove();
    document.body.classList.toggle('has-sheet', els.sheets.children.length > 0);
    layout();
  });
}

function addSheet(sheet) {
  els.sheets.append(sheet);
  document.body.classList.add('has-sheet');
  layout();
  return sheet;
}

function showOffer(offer) {
  const sheet = el('div', 'sheet');
  sheet.dataset.offer = offer.id;
  const what = offer.fileCount === 1 && offer.names.length === 1 ? offer.names[0] : files(offer.fileCount);
  const { head } = sheetHead(offer.from, `${offer.from.name} would like to share`, `${what} · ${formatBytes(offer.totalBytes)}`);
  sheet.append(head);

  if (offer.names.length > 1 || offer.fileCount > 1) {
    const chips = el('div', 'chips');
    for (const name of offer.names.slice(0, 6)) chips.append(text('span', 'chip', name));
    if (offer.names.length > 6) chips.append(text('span', 'chip', `${offer.names.length - 6} more`));
    sheet.append(chips);
  }

  const check = el('label', 'check');
  const box = document.createElement('input');
  box.type = 'checkbox';
  check.append(box, document.createTextNode('Always accept from this device'));
  sheet.append(check);

  // A device that isn't one of mine can be made one while accepting.
  const keep = document.createElement('input');
  keep.type = 'checkbox';
  if (!isMine(offer.from.id)) {
    const row = el('label', 'check');
    row.append(keep, document.createTextNode('Add to My devices'));
    sheet.append(row);
  }

  const actions = el('div', 'actions');
  const decline = text('button', 'btn', 'Decline');
  const accept = text('button', 'btn primary', 'Accept');
  actions.append(decline, accept);
  sheet.append(actions);

  decline.addEventListener('click', () => {
    api.replyToOffer(offer.id, false);
    endOffer(offer.id);
  });
  accept.addEventListener('click', () => {
    api.replyToOffer(offer.id, true, box.checked ? { id: offer.from.id, name: offer.from.name } : null);
    if (box.checked) setTrustedCount(state.trustedCount + 1);
    if (keep.checked) setDevice(offer.from, true);
    endOffer(offer.id);
  });

  addSheet(sheet);
  // Whoever is asking shows up on the radar until they get an answer.
  state.asking.set(offer.id, offer.from.id);
  renderPeers();
  accept.focus();
}

function endOffer(id) {
  const sheet = els.sheets.querySelector(`[data-offer="${CSS.escape(id)}"]`);
  if (sheet) closeSheet(sheet);
  if (state.asking.delete(id)) renderPeers();
}

// ---------- sending what's on the clipboard ----------

let reading = false; // a click is waiting on the clipboard
let confirming = null; // { peerId, sheet } while the "Send to …?" card is up

function setClipKind(kind) {
  if (state.clipKind === kind) return;
  state.clipKind = kind;
  renderHint();
}

// The hint under the radar says what a click would send, so it's no surprise.
async function refreshClip() {
  try {
    setClipKind((await api.peekClipboard()).kind);
  } catch {
    setClipKind('empty');
  }
}

window.addEventListener('focus', refreshClip);

// The text as a URL when it's nothing but one web link.
function linkIn(value) {
  const trimmed = value.trim();
  if (!/^https?:\/\/\S+$/i.test(trimmed)) return null;
  try {
    return new URL(trimmed);
  } catch {
    return null;
  }
}

function nudge(node) {
  if (fx.reduced()) return;
  node.animate([{ scale: '1' }, { scale: '1.025', offset: 0.35 }, { scale: '1' }], { duration: 320, easing: 'ease-out' });
}

function closeConfirm() {
  if (!confirming) return;
  peerNode(confirming.peerId)?.classList.remove('chosen');
  closeSheet(confirming.sheet);
  confirming = null;
}

// Nothing leaves this computer on a single click: the card shows exactly what's on the
// clipboard and where it's going, and the chosen device lights up while it waits.
function showSendConfirm(peerId, clip) {
  closeConfirm();
  const peer = state.peers.get(peerId);
  const sheet = el('div', 'sheet confirm');
  const isText = clip.kind === 'text';
  const link = isText && linkIn(clip.text);

  let sub;
  if (link) sub = `Copied link · ${link.hostname}`;
  else if (isText) sub = `Copied text · ${characters([...clip.text].length)}`;
  else if (clip.kind === 'image') sub = `Copied image · ${clip.width} × ${clip.height} · ${formatBytes(clip.totalBytes)}`;
  else if (clip.names.length === 1) sub = `${clip.names[0]} · ${formatBytes(clip.totalBytes)}`;
  else sub = `${pluralize(clip.names.length, 'copied item', 'copied items')} · ${formatBytes(clip.totalBytes)}`;
  sheet.append(sheetHead(peer, `Send to ${peer.name}?`, sub).head);

  if (isText) {
    const shown = clip.text.trim();
    const quote = text('div', `clip-text${link ? ' link' : ''}`, shown.length > CONFIRM_PREVIEW_CHARS ? `${shown.slice(0, CONFIRM_PREVIEW_CHARS).trimEnd()}…` : shown);
    sheet.append(quote);
    // Only fade the bottom edge when there's more than fits.
    requestAnimationFrame(() => quote.classList.toggle('clipped', quote.scrollHeight > quote.clientHeight + 1));
  } else if (clip.kind === 'image') {
    const frame = el('div', 'clip-image');
    const img = document.createElement('img');
    img.src = clip.preview;
    img.alt = '';
    img.draggable = false;
    frame.append(img);
    sheet.append(frame);
  } else if (clip.names.length > 1) {
    const chips = el('div', 'chips');
    for (const name of clip.names.slice(0, 6)) chips.append(text('span', 'chip', name));
    if (clip.names.length > 6) chips.append(text('span', 'chip', `${clip.names.length - 6} more`));
    sheet.append(chips);
  }

  const actions = el('div', 'actions');
  const cancel = text('button', 'btn', 'Cancel');
  const ok = text('button', 'btn primary', 'Send');
  actions.append(cancel, ok);
  const other = text('button', 'link subtle sheet-alt', 'Choose files instead…');
  sheet.append(actions, other);

  cancel.addEventListener('click', closeConfirm);
  other.addEventListener('click', () => {
    closeConfirm();
    pickAndSend(peerId);
  });
  ok.addEventListener('click', async () => {
    closeConfirm();
    if (busy(peerId) || !state.peers.has(peerId)) return;
    const chip = isText ? textChip(clip.text) : fileChip(clip.paths);
    await fly(chip, centerOf(els.meAvatar), peerAvatar(peerId), { burst: true });
    if (isText) send(peerId, null, clip.text);
    else send(peerId, clip.paths);
  });

  confirming = { peerId, sheet };
  peerNode(peerId)?.classList.add('chosen');
  addSheet(sheet);
  ok.focus();
}

// ---------- text from another device ----------

const waiting = []; // messages that arrived while one is on screen
let showing = null; // { card, close, copy } for the message on screen

function receiveMessage(message) {
  if (showing) {
    if (waiting.length < MAX_WAITING_MESSAGES) waiting.push(message);
    renderWaiting();
  } else {
    showMessage(message);
  }
}

function renderWaiting() {
  const pill = showing?.card.querySelector('.message-more');
  if (!pill) return;
  pill.hidden = waiting.length === 0;
  pill.textContent = `${waiting.length} more`;
}

// The text opens as a card over the window, growing out of the device that sent it.
function showMessage(message) {
  const { from, text: body } = message;
  const link = linkIn(body);
  const time = new Date(message.at || Date.now()).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

  const card = el('div', 'message');
  card.setAttribute('role', 'dialog');
  card.setAttribute('aria-modal', 'true');
  card.setAttribute('aria-label', `Text from ${from.name}`);
  const { head } = sheetHead(from, `${from.name} sent you ${link ? 'a link' : 'text'}`, `${time} · ${link ? link.hostname : characters([...body].length)}`);
  const more = el('span', 'message-more');
  more.hidden = true;
  head.append(more);

  const content = text('div', `message-text${link ? ' link' : ''}`, body);
  content.tabIndex = 0;

  const actions = el('div', `actions${link ? ' three' : ''}`);
  const close = text('button', 'btn', 'Close');
  const copy = el('button', 'btn primary copy', `<span class="copy-label">Copy</span><span class="copy-done">${glyphs.check}Copied</span>`);
  actions.append(close);
  if (link) {
    const open = text('button', 'btn', 'Open Link');
    open.addEventListener('click', () => api.openLink(link.href));
    actions.append(open);
  }
  actions.append(copy);
  card.append(head, content, actions);

  let copiedTimer;
  const copyAll = async () => {
    await api.copyText(body);
    setClipKind('text');
    copy.classList.add('copied');
    clearTimeout(copiedTimer);
    copiedTimer = setTimeout(() => copy.classList.remove('copied'), 1600);
  };
  const closeCard = () => {
    if (showing?.card !== card || card.classList.contains('out')) return;
    clearTimeout(copiedTimer);
    card.classList.add('out');
    if (!waiting.length) els.modal.classList.add('out');
    card.addEventListener('animationend', () => {
      card.remove();
      showing = null;
      const next = waiting.shift();
      if (next) {
        showMessage(next);
      } else {
        els.modal.hidden = true;
        els.modal.classList.remove('out');
        document.body.classList.remove('has-modal');
      }
    });
  };
  copy.addEventListener('click', copyAll);
  close.addEventListener('click', closeCard);

  showing = { card, close: closeCard, copy: copyAll };
  els.modal.hidden = false;
  document.body.classList.add('has-modal');
  els.modal.append(card);
  renderWaiting();

  // Grow from the sender's avatar if it's on the radar, from the top edge otherwise.
  const box = card.getBoundingClientRect();
  const avatar = peerAvatar(from.id);
  const origin = avatar ? centerOf(avatar) : { x: window.innerWidth / 2, y: 0 };
  card.style.transformOrigin = `${origin.x - box.left}px ${origin.y - box.top}px`;
  card.classList.add('in');
  copy.focus();
}

// Clicking outside the card leaves it alone (text is easy to lose); Esc and Close dismiss it.
// A text that arrives while the Networks dialog is up opens over it, so it goes first.
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && (showing || networksDialog || confirming)) {
    e.preventDefault();
    if (showing) showing.close();
    else if (networksDialog) networksDialog.close();
    else closeConfirm();
    return;
  }
  const card = showing?.card || networksDialog?.card;
  if (!card) return;
  // Ctrl/⌘C with nothing selected copies the whole text.
  if (showing && e.key.toLowerCase() === 'c' && (e.ctrlKey || e.metaKey) && !String(getSelection())) {
    e.preventDefault();
    showing.copy();
  }
  // Tab stays inside the card while it's open.
  if (e.key === 'Tab') {
    const stops = [...card.querySelectorAll('button, [tabindex="0"]')];
    const at = stops.indexOf(document.activeElement);
    e.preventDefault();
    stops[(at + (e.shiftKey ? stops.length - 1 : 1)) % stops.length].focus();
  }
});

const incoming = new Map(); // transfer id -> { sheet, bar, sub }

function showIncoming(e) {
  const sheet = el('div', 'sheet');
  const { head, subNode } = sheetHead(e.from, `Receiving from ${e.from.name}`, `${files(e.fileCount)} · ${formatBytes(e.totalBytes)}`);
  const progress = el('div', 'progress', '<span></span>');
  sheet.append(head, progress);
  addSheet(sheet);
  incoming.set(e.id, { sheet, bar: progress.firstChild, sub: subNode, total: e.totalBytes, fileCount: e.fileCount });
}

function finishIncoming(e) {
  const item = incoming.get(e.id);
  incoming.delete(e.id);
  if (!item) return;
  item.sheet.classList.add('done');
  item.bar.style.width = '100%';
  item.sheet.querySelector('.sheet-title').textContent = `Received from ${e.from.name}`;
  item.sub.textContent = e.fileCount === 1 ? baseName(e.paths[0]) : `${files(e.fileCount)} · ${formatBytes(e.totalBytes)}`;
  const actions = el('div', 'actions');
  const close = text('button', 'btn', 'Done');
  const show = text('button', 'btn primary', state.self?.platform === 'darwin' ? 'Show in Finder' : 'Show in Folder');
  actions.append(close, show);
  item.sheet.append(actions);
  close.addEventListener('click', () => closeSheet(item.sheet));
  show.addEventListener('click', () => {
    api.reveal(e.paths[0]);
    closeSheet(item.sheet);
  });
  setTimeout(() => closeSheet(item.sheet), 12000);
}

function failIncoming(e) {
  const item = incoming.get(e.id);
  incoming.delete(e.id);
  if (item) closeSheet(item.sheet);
  toast(`The transfer from ${e.from.name} was interrupted.`);
}

function toast(message) {
  const node = text('div', 'toast', message);
  addSheet(node);
  setTimeout(() => closeSheet(node), 3200);
}

// ---------- events from the main process ----------

function handle(event) {
  switch (event.type) {
    case 'peers': {
      state.peers = new Map(event.peers.map((p) => [p.id, p]));
      if (confirming && !state.peers.has(confirming.peerId)) closeConfirm();
      renderPeers();
      updateBridge();
      break;
    }
    case 'send-progress': {
      const act = state.activity.get(event.peerId);
      if (!act || act.result) break;
      Object.assign(act, { id: event.id, stage: event.stage, sent: event.sent, total: event.total });
      renderActivity(event.peerId);
      break;
    }
    case 'send-done':
      settleActivity(event.peerId, 'done', 'out');
      break;
    case 'send-failed':
      if (event.cancelled) setActivity(event.peerId, null);
      else if (event.declined) settleActivity(event.peerId, 'declined', 'out');
      else {
        settleActivity(event.peerId, 'failed', 'out');
        toast(`Couldn’t send: ${event.error}`);
      }
      break;
    case 'offer':
      showOffer(event.offer);
      break;
    case 'offer-expired':
      endOffer(event.id);
      break;
    case 'devices':
      setDevices(event.devices);
      break;
    case 'receive-start': {
      showIncoming(event);
      const avatar = peerAvatar(event.from.id);
      if (state.peers.has(event.from.id)) {
        setActivity(event.from.id, { dir: 'in', id: event.id, stage: 'sending', sent: 0, total: event.totalBytes });
      }
      // The light comes from the sender; from the top edge if it isn't on the radar.
      if (avatar) burstFrom(avatar);
      else burstAt(window.innerWidth / 2, 0);
      break;
    }
    case 'receive-progress': {
      const item = incoming.get(event.id);
      if (item) {
        const p = percent(event.sent, event.total);
        item.bar.style.width = `${p}%`;
        item.sub.textContent = `${formatBytes(event.sent)} of ${formatBytes(event.total)} · ${p}%`;
      }
      const act = state.activity.get(event.from.id);
      if (act?.dir === 'in' && !act.result) {
        act.sent = event.sent;
        renderActivity(event.from.id);
      }
      break;
    }
    case 'receive-done': {
      finishIncoming(event);
      const avatar = peerAvatar(event.from.id);
      if (avatar) fly(fileChip(event.paths), centerOf(avatar), els.meAvatar);
      // Settle even if the sender is off the radar right now, or it would look busy forever.
      if (state.activity.get(event.from.id)?.dir === 'in') settleActivity(event.from.id, 'done', 'in');
      break;
    }
    case 'receive-failed':
      failIncoming(event);
      if (state.activity.get(event.from.id)?.dir === 'in') settleActivity(event.from.id, 'failed', 'in');
      break;
    case 'message': {
      receiveMessage(event);
      const avatar = peerAvatar(event.from.id);
      if (avatar) burstFrom(avatar);
      else burstAt(window.innerWidth / 2, 0);
      if (state.peers.has(event.from.id) && !busy(event.from.id)) settleActivity(event.from.id, 'done', 'in');
      break;
    }
    case 'demo-burst':
      // Only demo.js sends this, so the effect can be captured mid-animation.
      burstFrom(peerAvatar(event.peerId));
      break;
  }
}

// ---------- this device + footer ----------

function renderSelf() {
  const platform = platformClass(state.self.platform);
  els.meAvatar.className = `avatar me-avatar ${platform}`;
  els.meAvatar.innerHTML = glyphFor(state.self.platform);
  els.meName.textContent = state.self.name;
  els.meCaption.textContent = { darwin: 'This Mac', win32: 'This PC', linux: 'This computer' }[platform] || 'This device';
}

function startRename() {
  els.meNameInput.value = state.self.name;
  els.meName.hidden = true;
  els.meNameInput.hidden = false;
  els.meNameInput.focus();
  els.meNameInput.select();
}

async function commitRename(save) {
  if (els.meNameInput.hidden) return;
  els.meNameInput.hidden = true;
  els.meName.hidden = false;
  if (save && els.meNameInput.value.trim() && els.meNameInput.value.trim() !== state.self.name) {
    state.self.name = await api.rename(els.meNameInput.value);
    renderSelf();
  }
}

els.meName.addEventListener('click', startRename);
els.meNameInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') commitRename(true);
  if (e.key === 'Escape') commitRename(false);
});
els.meNameInput.addEventListener('blur', () => commitRename(true));

function renderDownloads() {
  els.openDownloads.textContent = shortPath(state.downloadDir);
  els.openDownloads.title = state.downloadDir;
}

function setTrustedCount(count) {
  state.trustedCount = count;
  els.forgetTrusted.hidden = els.trustedDot.hidden = count === 0;
  els.forgetTrusted.textContent = `Forget ${pluralize(count, 'trusted device', 'trusted devices')}`;
}

els.openDownloads.addEventListener('click', () => api.openDownloads());
els.changeDir.addEventListener('click', async () => {
  state.downloadDir = await api.chooseDownloadDir();
  renderDownloads();
});
els.forgetTrusted.addEventListener('click', async () => setTrustedCount(await api.forgetTrusted()));

// ---------- my devices / everyone ----------

function setDevices(devices) {
  state.devices = new Map(Object.entries(devices || {}));
  renderPeers();
  updateBridge();
}

// Ticking a device in "Everyone" keeps it in "My devices"; unticking takes it out.
async function setDevice(device, added) {
  const { id, name, platform } = device;
  if (added) state.devices.set(id, { name, platform });
  else state.devices.delete(id);
  renderPeers();
  updateBridge();
  try {
    setDevices(await api.setDevice({ id, name, platform }, added));
  } catch (err) {
    toast(`Couldn’t save that: ${err.message}`);
  }
}

function setView(view) {
  state.view = view;
  document.body.classList.toggle('view-everyone', view === 'everyone');
  for (const button of els.viewSwitch.querySelectorAll('button')) {
    const on = button.dataset.view === view;
    button.setAttribute('aria-checked', String(on));
    button.tabIndex = on ? 0 : -1;
  }
  // A "Send to …?" card can't outlive its device leaving the radar.
  if (confirming && !shownPeers().some((peer) => peer.id === confirming.peerId)) closeConfirm();
  renderPeers();
  updateBridge();
}

els.viewSwitch.addEventListener('click', (e) => {
  const button = e.target.closest('button[data-view]');
  if (button && button.dataset.view !== state.view) setView(button.dataset.view);
});

// Arrow keys move between the options of a segmented control, like a native one.
function arrowKeys(group) {
  group.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const buttons = [...group.querySelectorAll('button')];
    const current = buttons.findIndex((b) => b.getAttribute('aria-checked') === 'true');
    const next = buttons[(current + (e.key === 'ArrowRight' ? 1 : buttons.length - 1)) % buttons.length];
    next.focus();
    next.click();
  });
}

arrowKeys(els.viewSwitch);
arrowKeys(els.themeSwitch);

// ---------- networks ----------

let networksDialog = null; // { card, close } while the Networks dialog is up

// The names to show for the interfaces Air Drop is limited to; none when it uses every network.
function chosenNetworks() {
  const { selected, interfaces } = state.networks;
  return (selected || []).map((name) => interfaces.find((item) => item.name === name)?.label || name);
}

function setNetworks(networks) {
  state.networks = networks;
  const only = chosenNetworks();
  els.networks.classList.toggle('on', only.length > 0);
  els.networks.title = only.length ? `Networks: only ${listing.format(only)}` : 'Networks: all';
  renderHint();
}

function networkRow(title, sub) {
  const row = el('button', 'net-row');
  row.setAttribute('role', 'checkbox');
  const body = el('div', 'net-text');
  body.append(text('div', 'net-name', title), text('div', 'net-sub', sub));
  row.append(body, el('span', 'net-check', glyphs.check));
  return row;
}

// A computer is often on several networks at once: Wi-Fi, a VPN such as ZeroTier, a virtual
// machine's switch. Air Drop uses them all unless some are picked here; then it only looks for
// devices on those, and can only be seen and reached from those.
async function openNetworks() {
  if (networksDialog || showing) return;
  const pending = { card: null, close: () => {} };
  networksDialog = pending; // taken while the list loads, so a double click opens one dialog
  let data = state.networks;
  try {
    data = await api.networks();
  } catch {
    // Show what was known at launch.
  }
  if (networksDialog !== pending) return;
  setNetworks(data);

  const chosen = new Set(data.selected || []); // empty: every network
  const card = el('div', 'dialog');
  card.setAttribute('role', 'dialog');
  card.setAttribute('aria-modal', 'true');
  card.setAttribute('aria-label', 'Networks');
  const head = el('div', 'sheet-text');
  head.append(
    text('div', 'sheet-title', 'Networks'),
    text('div', 'sheet-sub', 'Choose where Air Drop looks for devices. It stays invisible on the networks you leave out.'),
  );

  const list = el('div', 'net-list');
  const all = networkRow('All networks', 'Every network this computer is on');
  const allGroup = el('div', 'net-group');
  allGroup.append(all);
  list.append(allGroup);

  const rows = new Map(); // interface name -> row
  const group = el('div', 'net-group');
  for (const item of data.interfaces) {
    const found = item.peers ? ` · ${pluralize(item.peers, 'device', 'devices')}` : '';
    const row = networkRow(item.label, item.connected ? `${item.addresses.join(', ')}${found}` : 'Not connected');
    row.classList.toggle('off', !item.connected);
    if (item.label !== item.name) row.title = item.name;
    row.addEventListener('click', () => {
      if (!chosen.delete(item.name)) chosen.add(item.name);
      update();
    });
    rows.set(item.name, row);
    group.append(row);
  }
  if (rows.size) list.append(group);
  else list.append(text('div', 'net-empty', 'This computer isn’t connected to a network.'));

  function update() {
    all.setAttribute('aria-checked', String(chosen.size === 0));
    for (const [name, row] of rows) row.setAttribute('aria-checked', String(chosen.has(name)));
  }
  all.addEventListener('click', () => {
    chosen.clear();
    update();
  });
  update();

  const actions = el('div', 'actions');
  const cancel = text('button', 'btn', 'Cancel');
  const done = text('button', 'btn primary', 'Done');
  actions.append(cancel, done);
  card.append(head, list, actions);

  const close = () => {
    if (networksDialog?.card !== card || card.classList.contains('out')) return;
    card.classList.add('out');
    els.settingsModal.classList.add('out');
    card.addEventListener('animationend', () => {
      card.remove();
      networksDialog = null;
      els.settingsModal.hidden = true;
      els.settingsModal.classList.remove('out');
    });
  };
  cancel.addEventListener('click', close);
  done.addEventListener('click', async () => {
    done.disabled = true;
    try {
      setNetworks(await api.setNetworks(chosen.size ? [...chosen] : null));
    } catch (err) {
      toast(`Couldn’t change the networks: ${err.message}`);
    }
    close();
  });

  networksDialog = { card, close };
  els.settingsModal.hidden = false;
  els.settingsModal.append(card);

  // Grows out of the button that opened it.
  const box = card.getBoundingClientRect();
  const origin = centerOf(els.networks);
  card.style.transformOrigin = `${origin.x - box.left}px ${origin.y - box.top}px`;
  card.classList.add('in');
  done.focus();
}

els.networks.addEventListener('click', openNetworks);
// Nothing is lost by dismissing this one, so a click outside it cancels.
els.settingsModal.addEventListener('click', (e) => {
  if (e.target === els.settingsModal) networksDialog?.close();
});

window.addEventListener('resize', layout);

function renderTheme(theme) {
  for (const button of els.themeSwitch.querySelectorAll('button')) {
    const on = button.dataset.theme === theme;
    button.setAttribute('aria-checked', String(on));
    button.tabIndex = on ? 0 : -1;
  }
}

els.themeSwitch.addEventListener('click', async (e) => {
  const button = e.target.closest('button[data-theme]');
  if (button) renderTheme(await api.setTheme(button.dataset.theme));
});

async function main() {
  const data = await api.init();
  renderTheme(data.theme || 'system');
  state.self = data.self;
  state.downloadDir = data.downloadDir;
  state.peers = new Map(data.peers.map((p) => [p.id, p]));
  state.devices = new Map(Object.entries(data.devices || {}));
  renderSelf();
  renderDownloads();
  setTrustedCount(data.trustedCount);
  if (data.networks) setNetworks(data.networks);
  // With devices of my own, the radar opens on them; until then it shows everyone.
  setView(state.devices.size ? 'mine' : 'everyone');
  api.onEvent(handle);
  refreshClip();
}

main();
