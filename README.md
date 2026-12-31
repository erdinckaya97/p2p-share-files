<div align="center">

# 🔗 P2P Share

**Share files, images, code, and text directly from device to device, without uploading them to a server.**

Send the link and let the browser do the rest. The share stays alive as long as one device is online.

[![Cloudflare Pages](https://img.shields.io/badge/Cloudflare-Pages-F38020?style=for-the-badge&logo=cloudflare&logoColor=white)](https://pages.cloudflare.com/)
[![WebRTC](https://img.shields.io/badge/WebRTC-P2P-333333?style=for-the-badge&logo=webrtc&logoColor=white)](https://webrtc.org/)
[![Free](https://img.shields.io/badge/Cost-Free-10b981?style=for-the-badge&logo=cloudflare&logoColor=white)](#-setup)
[![License](https://img.shields.io/badge/License-MIT-6366f1?style=for-the-badge)](#-license)

[Features](#-features) · [How it works](#-how-it-works) · [Setup](#-setup) · [Configuration](#️-configuration) · [Security](#-security)

</div>

---

## ✨ Features

<table>
<tr>
<td width="50%" valign="top">

### ⚡ Direct transfer
Files travel browser to browser over WebRTC. No size or file count limits, no server in the middle.

</td>
<td width="50%" valign="top">

### 👥 Living rooms
Every device that receives all files automatically becomes a source. Even if the original sender leaves, **any device that is still online** takes over the share.

</td>
</tr>
<tr>
<td width="50%" valign="top">

### 🆓 Free, no extra services
Runs entirely on the free Cloudflare Pages plan. No database, no storage bucket, no credit card.

</td>
<td width="50%" valign="top">

### 🔄 Resilient to drops
If the connection breaks mid-transfer, the receiver resumes where it left off as soon as a source is available again.

</td>
</tr>
<tr>
<td width="50%" valign="top">

### 🔒 Private by design
Files go straight between devices over encrypted WebRTC channels. Nothing is uploaded or stored anywhere.

</td>
<td width="50%" valign="top">

### 📱 Works everywhere
Mobile-friendly UI in light and dark, QR code sharing, native share support, and Turkish / English language switching.

</td>
</tr>
<tr>
<td width="50%" valign="top">

### 📋 Paste anything (`Ctrl/⌘+V`)
Drag & drop, pick files, or paste files, screenshots, code snippets, and plain text directly from your clipboard — no browser permission popups.

</td>
<td width="50%" valign="top">

### 👁️ Rich inline previews
Large image previews with full-screen lightbox zoom, plus automatic language detection & syntax highlighting for 16 languages (PHP, Python, HTML, CSS, JS/TS, Rust, Go, SQL, JSON, etc.) with one-click copy and `.ext` download.

</td>
</tr>
</table>

## 🧭 How it works

A share link is a **room**:

```
https://site.pages.dev/?r=<roomId>#<encryptionKey>
```

Whoever currently holds the room's ID serves the files. If that device goes away, the room does not die:

```mermaid
flowchart LR
    A["👤 Sender<br/>picks files"] -->|WebRTC| B["👤 Receiver 1"]
    A -->|WebRTC| C["👤 Receiver 2"]
    B -->|"takes over when<br/>the sender leaves"| D["👤 Late joiner"]
    C -.->|"or this one,<br/>whoever is online"| D
```

| Situation | What happens |
| --- | --- |
| Sender is online | Receivers download directly from the sender |
| Sender left, a finished receiver is online | That receiver becomes the source in ~1 second and serves newcomers |
| Nobody with the files is online | Receivers wait and connect automatically as soon as a source comes back |
| Connection drops mid-transfer | The rest is completed from the next available source |

> [!NOTE]
> Closed tabs and dropped connections are detected within ~10 seconds and the room recovers automatically.

## 🚀 Setup

This repository is connected to Cloudflare Pages through GitHub. **Every push to `main` is deployed automatically.** No other Cloudflare service is required.

### 1. Check the project name

The `name` in `wrangler.toml` must match your Pages project name:

```toml
name = "p2p-share-files"   # your project name in the Pages dashboard
```

### 2. Pages build settings

Pages project → **Settings → Builds & deployments**

| Setting | Value |
| --- | --- |
| Framework preset | `None` |
| Build command | *(leave empty)* |
| Build output directory | `public` |

### 3. Push to GitHub

```bash
git push origin main
```

Cloudflare Pages picks up the change and deploys it. That's it. 🎉

> [!IMPORTANT]
> `wrangler.toml` is the source of truth for the project configuration. Settings in this file take precedence over the Pages dashboard.

## ⚙️ Configuration

<details>
<summary><b>☁️ Optional: encrypted cloud backup (requires Cloudflare R2)</b></summary>

<br>

The app includes an optional backup for when nobody is online: files are encrypted in the browser with AES-256-GCM and stored temporarily on Cloudflare R2. The key lives in the `#` part of the link, so Cloudflare cannot read the files. The backup is kept for a while after the last device leaves, then deleted automatically.

It is **disabled by default** because R2 requires a payment method on your Cloudflare account. To enable it:

1. Cloudflare dashboard → **R2 Object Storage** → create a bucket named `p2p-share-relay`.
2. Uncomment the `[vars]` and `[[r2_buckets]]` blocks in `wrangler.toml` and push.

| Variable | Default | Description |
| --- | --- | --- |
| `RELAY_TTL_MINUTES` | `60` | How long the backup is kept after the last device leaves (minutes, max 1440). |
| `RELAY_MAX_MB` | `500` | Largest share that can be backed up. Bigger shares work over P2P only. |

> [!CAUTION]
> Enable the bucket binding only after the bucket exists, otherwise Pages deployments fail.

</details>

<details>
<summary><b>🌐 Optional: TURN server (for restrictive networks)</b></summary>

<br>

Some corporate networks and mobile carriers block direct WebRTC connections. You can enable Cloudflare's TURN service for these cases:

1. Cloudflare dashboard → **Realtime → TURN Server** → create a new key.
2. Pages project → **Settings → Variables and Secrets** → add two **secrets**:
   - `TURN_KEY_ID`
   - `TURN_KEY_API_TOKEN`
3. Redeploy (pushing an empty commit is enough).

TURN usage has a free monthly allowance; see Cloudflare's pricing page before enabling it.

</details>

<details>
<summary><b>🖥️ Using your own PeerServer</b></summary>

<br>

By default, the free PeerJS server (`0.peerjs.com`) is used for signaling. Files never pass through it; it only helps devices find each other.

To use your own server, edit `public/app.js`:

```js
peer: { debug: 1, host: 'peer.example.com', port: 443, path: '/', secure: true },
```

and add your domain to `connect-src` in `public/_headers`.

</details>

## 🔐 Security

- **P2P transfers** are protected by WebRTC's built-in DTLS encryption.
- Files are never uploaded; the signaling server only helps devices find each other.
- If you enable the optional cloud backup, it is encrypted in the browser with AES-256-GCM. The key is in the `#` part of the URL, which browsers never send to the server.
- File names, pasted text, and syntax-highlighted code are always rendered via safe DOM text nodes (no `innerHTML`, XSS-safe).
- A strict **Content-Security-Policy** is applied; no external scripts are loaded and libraries are vendored in the repo.

> [!WARNING]
> Anyone with the link can access the files. Only share it with people you trust.

## 📁 Project structure

```
📦 p2p-share-files
├── 📂 public/                 → Static site (Pages output directory)
│   ├── index.html
│   ├── app.js                 → Room, P2P, backup, clipboard paste & syntax highlighting
│   ├── styles.css
│   ├── icons.svg              → Lucide icons (ISC)
│   ├── 📂 fonts/              → Mona Sans (OFL)
│   ├── _headers               → Security headers
│   └── 📂 vendor/             → PeerJS 1.5.5, qrcode-generator
├── 📂 functions/api/          → Cloudflare Pages Functions
│   ├── relay/[[path]].js      → Optional encrypted backup API (R2, off by default)
│   └── turn.js                → Optional TURN credentials
└── wrangler.toml              → Pages configuration
```

<details>
<summary><b>💻 Local development</b></summary>

<br>

```bash
npm install
npm run dev
```

The site runs at `http://localhost:8788`. No Cloudflare account is needed.

</details>

## 📝 Notes

- Received files are kept in browser memory. For multi-gigabyte files, the device's memory may be the limit.
- At least one device that has all the files must stay online for others to download them.

## 📄 License

MIT

<div align="center">
<sub>Device to device over WebRTC · Runs on Cloudflare Pages</sub>
</div>
