<p align="center"><img src="build/icon.png" width="128" alt="Air Drop"></p>

<h1 align="center">Air Drop</h1>

<p align="center">Wireless file sharing between your Mac, your Windows PC and your Linux desktop. Drag a file onto the other computer and it's there.</p>

<p align="center"><a href="https://github.com/elitedev9283/air-drop/releases/latest"><b>Download</b></a> · <a href="https://github.com/elitedev9283/air-drop/releases">Releases</a></p>

## How it works

- Open Air Drop on both computers on the **same Wi-Fi or LAN**. They find each other automatically and appear on the radar.
- **Drag** files or folders onto the other computer.
- Or **copy, then click**: copy files, a screenshot or some text, then click the other computer. Air Drop shows what's on your clipboard and sends it once you press **Send**. With nothing copied, the click opens a file picker.
- Files: the other side gets an **Accept / Decline** card. Tick "Always accept from this device" for your own machines.
- Text: it pops up on the other computer straight away, with **Copy** and **Close** buttons (and **Open Link** when it's a web address). Text isn't saved anywhere; it's limited to 1 MB.
- Received files land in `Downloads/Air Drop` (changeable at the bottom of the window). Nothing is overwritten — a second copy becomes `photo (1).jpg`.
- **My devices / Everyone**: the switch above the radar. In **Everyone**, tick the devices you use; from then on Air Drop opens on **My devices** and shows only those (dimmed when they're switched off). Everyone still lists every device around, and you can send to any of them from there. A device that isn't one of yours can still send to you — it shows up while it's asking, and the Accept card can add it.
- On several networks at once — Wi-Fi plus a VPN such as ZeroTier, or a virtual machine's adapters? The **globe button** at the top picks which ones Air Drop uses. It then only looks for devices on those networks and stays invisible on the rest. Each network shows how many devices Air Drop currently hears on it.
- Closing the window keeps Air Drop running (in the Dock on macOS, in the tray on Windows and Linux) so it can still receive.

Files go straight from one computer to the other over your local network. No cloud, no account.

## Install

Download from the [latest release](https://github.com/elitedev9283/air-drop/releases/latest):

| Platform | File |
| --- | --- |
| Mac with Apple silicon (M1–M4) | `Air-Drop-mac-arm64.dmg` |
| Mac with Intel | `Air-Drop-mac-x64.dmg` |
| Windows 10/11 | `Air-Drop-windows-x64.exe` |
| Ubuntu 22.04+ (and other .deb-based Linux), 64-bit | `Air-Drop-linux-x64.deb` |

**macOS.** Air Drop isn't notarized by Apple yet, so the first launch is blocked. Drag Air Drop to Applications, then either run

```bash
xattr -cr "/Applications/Air Drop.app"
```

or open **System Settings → Privacy & Security** and click **Open Anyway**. Allow Local Network access when asked.

**Windows.** SmartScreen may warn about an unknown publisher: **More info → Run anyway**. When Windows Firewall asks, allow Air Drop on **Private networks**, and make sure your Wi-Fi network profile is set to **Private**.

**Linux.** Double-click the `.deb` to install it from App Center, or run

```bash
sudo apt install ./Air-Drop-linux-x64.deb
```

Ubuntu's firewall is off by default. If you turned it on, let Air Drop through: `sudo ufw allow 47800/udp && sudo ufw allow 47801/tcp`. The tray icon needs the AppIndicator support that Ubuntu ships with; on a desktop without a tray, opening Air Drop again brings its window back.

## Development

Requires Node.js 22.12+ (Electron's installer doesn't run on older 22.x).

```bash
npm install
npm start          # run the app
npm test           # discovery + file and text transfer smoke test, no Electron needed
npm run dist       # build an installer for the current OS
```

- Two copies on one machine (handy for testing): `AIRDROP_PROFILE=b npm start`.
- UI screenshots with demo data: `npx electron scripts/screenshot.js out.png "demo=offer&platform=darwin" 1500 dark`. The scenarios (`confirm-text`, `message`, …) are listed at the top of `src/renderer/demo.js`.
- Regenerate the icon: `npx electron scripts/render-icon.js`.

Pushing a tag like `v0.2.0` builds the installers on GitHub Actions and publishes them as a release. The website in `site/` is a static site with a few serverless functions: point a Vercel project at the `site` folder and it redeploys on every push to `main`; `npx vercel deploy --prod --yes` from the repo root deploys it by hand.

## Under the hood

| File | Role |
| --- | --- |
| `src/main/discovery.js` | Finds devices: UDP beacons on port 47800 every 1.5 s, on every network or only the chosen interfaces |
| `src/main/transfer.js` | Transfers: HTTP receiver on port 47801 (offer → streamed files, or a text message) and sender |
| `src/main/clipboard.js` | Reads what a click would send: copied files, an image, or text |
| `src/main/main.js` | Window, tray, notifications, wiring between UI and network |
| `src/renderer/` | UI: radar, drag & drop, the send animation |
| `site/` | The download website |

There's no encryption yet: Air Drop is meant for your home network, and every incoming file transfer needs your OK unless you've trusted the device. Text is only shown, never saved or run, so it arrives without asking.

## License

[MIT](LICENSE). Air Drop is not affiliated with Apple Inc. or Microsoft Corporation.
