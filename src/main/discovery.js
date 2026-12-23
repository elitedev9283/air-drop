const dgram = require('node:dgram');
const net = require('node:net');
const os = require('node:os');
const { EventEmitter } = require('node:events');

const DISCOVERY_PORT = 47800;
const BEACON_INTERVAL = 1500;
// Wi-Fi drops broadcast packets, especially under load or when a Mac's radio naps, so allow
// several missed beacons before a device leaves the radar.
const PEER_TTL = 10000;
const PROTOCOL = 'airdrop/1';
const GLOBAL_BROADCAST = '255.255.255.255';
const MAX_INTERFACES = 64;

const toInt = (ip) => ip.split('.').reduce((n, octet) => ((n << 8) | Number(octet)) >>> 0, 0);
const toIp = (n) => [24, 16, 8, 0].map((shift) => (n >>> shift) & 255).join('.');

// The IPv4 networks this machine is on right now: one entry per address of every interface
// (Wi-Fi, Ethernet, a ZeroTier or other VPN adapter, a virtual machine's switch…).
function listNetworks() {
  const out = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    for (const a of addrs || []) {
      if (a.family !== 'IPv4' || a.internal || !a.netmask) continue;
      const mask = toInt(a.netmask);
      const base = (toInt(a.address) & mask) >>> 0;
      out.push({ name, address: a.address, netmask: a.netmask, base, mask, broadcast: toIp((base | ~mask) >>> 0) });
    }
  }
  return out;
}

function inNetwork(address, network) {
  return net.isIPv4(address) && ((toInt(address) & network.mask) >>> 0) === network.base;
}

// A saved choice of interface names: a clean list, or null for "every network".
function cleanInterfaces(names) {
  if (!Array.isArray(names)) return null;
  const clean = [...new Set(names.filter((name) => typeof name === 'string' && name && name.length <= 256))];
  return clean.length ? clean.slice(0, MAX_INTERFACES) : null;
}

// Finds other Air Drop instances on the local network with UDP broadcast beacons.
// Emits 'change' with the current peer list whenever a peer appears, changes or leaves.
//
// `interfaces` narrows it to the named network interfaces: beacons only go out on their
// subnets and only devices on those subnets are listed. null means every network.
class Discovery extends EventEmitter {
  constructor(self, { port = DISCOVERY_PORT, interfaces = null } = {}) {
    super();
    this.self = self;
    this.port = port;
    this.peers = new Map();
    this.interfaces = cleanInterfaces(interfaces);
    this.networks = [];
  }

  start() {
    this.refreshNetworks();
    this.socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    this.socket.on('message', (msg, rinfo) => this.handle(msg, rinfo));
    this.socket.on('error', (err) => this.emit('error', err));
    this.socket.bind(this.port, () => {
      this.socket.setBroadcast(true);
      this.beacon();
    });
    this.timer = setInterval(() => {
      this.beacon();
      this.sweep();
    }, BEACON_INTERVAL);
  }

  stop() {
    clearInterval(this.timer);
    if (!this.socket) return;
    this.send({ type: 'bye' });
    const socket = this.socket;
    this.socket = null;
    setTimeout(() => socket.close(), 100);
  }

  // Re-announce right away, e.g. after the user renames this device.
  update(patch) {
    Object.assign(this.self, patch);
    this.beacon();
  }

  // Switches to another choice of interfaces (names, or null for every network) on the fly.
  setInterfaces(names) {
    const before = this.targets();
    this.interfaces = cleanInterfaces(names);
    this.refreshNetworks();
    const after = this.targets();
    // Leave the networks that were just switched off right away, rather than lingering on
    // their radars until the beacons time out. The global address is skipped: it could land
    // on a network that's still in use.
    this.send(
      { type: 'bye' },
      before.filter((address) => address !== GLOBAL_BROADCAST && !after.includes(address)),
    );
    let removed = false;
    for (const [id, peer] of this.peers) {
      if (this.allows(peer.address)) continue;
      this.peers.delete(id);
      removed = true;
    }
    if (removed) this.changed();
    this.beacon();
  }

  // Interfaces come and go (a VPN connects, Wi-Fi changes network), so this is re-read on
  // every beacon rather than once.
  refreshNetworks() {
    const all = listNetworks();
    this.networks = this.interfaces ? all.filter((network) => this.interfaces.includes(network.name)) : all;
  }

  // Whether an address belongs to a network Air Drop is using.
  allows(address) {
    return !this.interfaces || this.networks.some((network) => inNetwork(address, network));
  }

  // Where beacons go: the broadcast address of every network in use. Some routers drop
  // 255.255.255.255, so subnet broadcasts are what usually gets through; the global one is
  // only added when every network is in use, since the OS picks the interface it leaves by.
  targets() {
    const out = new Set(this.interfaces ? [] : [GLOBAL_BROADCAST]);
    for (const network of this.networks) out.add(network.broadcast);
    return [...out];
  }

  list() {
    return [...this.peers.values()].map(({ lastSeen, heard, ...peer }) => peer);
  }

  // How many devices are announcing themselves on the given networks. A device that's on
  // several networks counts on each, wherever it was heard last.
  countOn(networks) {
    const fresh = Date.now() - PEER_TTL;
    let count = 0;
    for (const peer of this.peers.values()) {
      const there = [...peer.heard].some(([address, at]) => at >= fresh && networks.some((network) => inNetwork(address, network)));
      if (there) count++;
    }
    return count;
  }

  get(id) {
    return this.peers.get(id);
  }

  // Traffic from a peer (a transfer in either direction) proves it's alive even when its
  // beacons are getting lost, so it keeps the peer on the radar too.
  touch(id) {
    const peer = this.peers.get(id);
    if (peer) peer.lastSeen = Date.now();
  }

  beacon() {
    this.refreshNetworks();
    this.send({ type: 'hello' });
  }

  send(extra, addresses = this.targets()) {
    if (!this.socket) return;
    const { id, name, platform, port } = this.self;
    const msg = Buffer.from(JSON.stringify({ proto: PROTOCOL, id, name, platform, port, ...extra }));
    for (const address of addresses) {
      this.socket.send(msg, this.port, address, () => {});
    }
  }

  handle(msg, rinfo) {
    // A device that's also on a network that isn't in use announces itself from there too.
    if (!this.allows(rinfo.address)) return;
    let data;
    try {
      data = JSON.parse(msg.toString());
    } catch {
      return;
    }
    if (data.proto !== PROTOCOL || !data.id || data.id === this.self.id) return;

    const prev = this.peers.get(data.id);
    if (data.type === 'bye') {
      // A device on two of our networks may only be leaving one of them: it's gone when the
      // goodbye comes from the address it was last heard at.
      if (prev?.address === rinfo.address && this.peers.delete(data.id)) this.changed();
      return;
    }

    const peer = {
      id: data.id,
      name: String(data.name || 'Unknown').slice(0, 64),
      platform: data.platform,
      address: rinfo.address,
      port: Number(data.port),
      lastSeen: Date.now(),
      // Every address it announces itself from, and when: one per network we share with it.
      heard: (prev?.heard || new Map()).set(rinfo.address, Date.now()),
    };
    this.peers.set(peer.id, peer);
    if (!prev || prev.name !== peer.name || prev.address !== peer.address || prev.port !== peer.port) {
      this.changed();
    }
  }

  sweep() {
    const now = Date.now();
    let removed = false;
    for (const [id, peer] of this.peers) {
      if (now - peer.lastSeen > PEER_TTL) {
        this.peers.delete(id);
        removed = true;
        continue;
      }
      for (const [address, at] of peer.heard) {
        if (now - at > PEER_TTL) peer.heard.delete(address);
      }
    }
    if (removed) this.changed();
  }

  changed() {
    this.emit('change', this.list());
  }
}

module.exports = { Discovery, DISCOVERY_PORT, listNetworks, inNetwork, cleanInterfaces };
