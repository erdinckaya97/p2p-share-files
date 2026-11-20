<div align="center">

# 🔗 P2P Share

**Share files directly from device to device, without uploading them to a server.**

Send the link and let the browser do the rest. The share stays alive as long as one device is online.

[![Cloudflare Pages](https://img.shields.io/badge/Cloudflare-Pages-F38020?style=for-the-badge&logo=cloudflare&logoColor=white)](https://pages.cloudflare.com/)
[![WebRTC](https://img.shields.io/badge/WebRTC-P2P-333333?style=for-the-badge&logo=webrtc&logoColor=white)](https://webrtc.org/)
[![Encryption](https://img.shields.io/badge/AES--256--GCM-End--to--end-10b981?style=for-the-badge&logo=letsencrypt&logoColor=white)](#-security)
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

### ☁️ Encrypted cloud backup
When nobody is online, files are downloaded from a temporary backup on Cloudflare R2. It is kept for **60 minutes** after the last device leaves, then deleted automatically.

</td>
<td width="50%" valign="top">

### 🔄 Resilient to drops
If the connection breaks mid-transfer, the receiver resumes where it left off, from another device or from the backup.

</td>
</tr>
<tr>
<td width="50%" valign="top">

### 🔒 End-to-end encrypted
The backup is encrypted in the browser with AES-256-GCM. The key lives in the `#` part of the link and never reaches the server.

</td>
<td width="50%" valign="top">

### 📱 Works everywhere
Mobile-friendly UI, QR code sharing, image previews, and Turkish / English language support.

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
    A -.->|encrypted backup| R[("☁️ Cloudflare R2<br/>temporary")]
    B -->|"takes over when<br/>the sender leaves"| D["👤 Late joiner"]
    R -.->|"when nobody<br/>is online"| E["👤 Receiver 3"]
```

| Situation | What happens |
| --- | --- |
| Sender is online | Receivers download directly from the sender |
| Sender left, a finished receiver is online | That receiver becomes the source in ~1 second and serves newcomers |
| Nobody is online | The receiver downloads from the encrypted backup and becomes the source itself |
| Connection drops mid-transfer | The rest is completed from another source or from the backup |

> [!NOTE]
> Closed tabs and dropped connections are detected within ~10 seconds and the room recovers automatically.

## 🚀 Setup

This repository is connected to Cloudflare Pages through GitHub. **Every push to `main` is deployed automatically.** For the cloud backup to work, you only need to create an R2 bucket on Cloudflare once.

### 1. Create the R2 bucket

Cloudflare dashboard → **R2 Object Storage** → **Create bucket**

- Bucket name: **`p2p-share-relay`** (must match `wrangler.toml`)
- Location: Automatic

Then add a rule under the bucket's **Settings → Object lifecycle rules**: *delete objects after 1 day*. The app does the actual cleanup; this rule is just a safety net.

### 2. Check the project name

The `name` in `wrangler.toml` must match your Pages project name:

```toml
name = "p2p-share-files"   # your project name in the Pages dashboard
```

### 3. Pages build settings

Pages project → **Settings → Builds & deployments**

| Setting | Value |
| --- | --- |
| Framework preset | `None` |
| Build command | *(leave empty)* |
| Build output directory | `public` |

### 4. Push to GitHub

```bash
git push origin main
```

Cloudflare Pages picks up the change and deploys it. That's it. 🎉

> [!IMPORTANT]
> `wrangler.toml` is the source of truth for the project configuration. The R2 binding and variables are read from this file; there is no need to add bindings in the Pages dashboard (bindings added there are ignored).

> [!TIP]
> Don't want the cloud backup? Just delete the `[[r2_buckets]]` block from `wrangler.toml`. The app switches to pure P2P mode automatically and no R2 bucket is needed.

## ⚙️ Configuration

Edit the `[vars]` section in `wrangler.toml` and push:

| Variable | Default | Description |
| --- | --- | --- |
| `RELAY_TTL_MINUTES` | `60` | How long the backup is kept after the last device leaves (minutes, max 1440). A backup never lives longer than 24 hours. |
| `RELAY_MAX_MB` | `500` | Largest share that can be backed up to the cloud. Bigger shares work over P2P only. |

<details>
<summary><b>🌐 Optional: TURN server (for restrictive networks)</b></summary>

<br>

Some corporate networks and mobile carriers block direct WebRTC connections. You can enable Cloudflare's TURN service for these cases:

1. Cloudflare dashboard → **Realtime → TURN Server** → create a new key.
2. Pages project → **Settings → Variables and Secrets** → add two **secrets**:
   - `TURN_KEY_ID`
   - `TURN_KEY_API_TOKEN`
3. Redeploy (pushing an empty commit is enough).

Even without TURN, the cloud backup kicks in when a direct connection cannot be established.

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
- **The cloud backup** is encrypted in the browser with AES-256-GCM. The key is in the `#` part of the URL, which browsers never send to the server, so Cloudflare cannot read your files.
- Each chunk is bound to its room ID and position, so chunks cannot be tampered with or reordered.
- Writing to or deleting a backup requires a secret token that only exists in the sender's browser.
- File names from other peers are always rendered as plain text (XSS protection).
- A strict **Content-Security-Policy** is applied; no external scripts are loaded and libraries are vendored in the repo.

> [!WARNING]
> Anyone with the link can access the files. Only share it with people you trust.

## 📁 Project structure

```
📦 p2p-share-files
├── 📂 public/                 → Static site (Pages output directory)
│   ├── index.html
│   ├── app.js                 → Room, P2P and backup logic
│   ├── styles.css
│   ├── _headers               → Security headers
│   └── 📂 vendor/             → PeerJS 1.5.5, qrcode-generator
├── 📂 functions/api/          → Cloudflare Pages Functions
│   ├── relay/[[path]].js      → Encrypted temporary backup API (R2)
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

The site runs at `http://localhost:8788`. R2 is simulated locally, so no Cloudflare account is needed.

</details>

## 📝 Notes

- Received files are kept in browser memory. For multi-gigabyte files, the device's memory may be the limit.
- The backup API is public, but room IDs are unguessable and size and lifetime are capped. If you notice abuse, lower `RELAY_MAX_MB`.

## 📄 License

MIT

<div align="center">
<sub>Device to device over WebRTC · Runs on Cloudflare Pages</sub>
</div>
