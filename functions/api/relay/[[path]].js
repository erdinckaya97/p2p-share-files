// Temporary, end-to-end encrypted fallback storage for rooms.
// The browser encrypts everything with a key that only lives in the URL fragment,
// so this function (and R2) only ever sees ciphertext.
//
// Layout in the R2 bucket bound as `RELAY`:
//   rooms/<room>/meta        encrypted manifest, expiry + owner token hash in customMetadata
//   rooms/<room>/c/<n>       encrypted chunk n of all files concatenated
//   exp/<expiresAt>/<room>   expiry index, swept opportunistically

const ROOM_RE = /^[a-z0-9]{8,32}$/;
const TOKEN_RE = /^[A-Za-z0-9_-]{16,128}$/;
const CHUNK_SIZE = 8 * 1024 * 1024;
const CHUNK_OVERHEAD = 12 + 16; // AES-GCM IV + tag
const MAX_MANIFEST_BYTES = 1024 * 1024;
const MAX_LIFETIME_MS = 24 * 60 * 60 * 1000;

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });

const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

function settings(env) {
  const ttlMinutes = clamp(Number(env.RELAY_TTL_MINUTES) || 60, 1, 1440);
  const maxMb = clamp(Number(env.RELAY_MAX_MB) || 500, 1, 10240);
  return { ttlMinutes, ttlMs: ttlMinutes * 60_000, maxBytes: maxMb * 1024 * 1024 };
}

const metaKey = (room) => `rooms/${room}/meta`;
const chunkKey = (room, n) => `rooms/${room}/c/${n}`;
const expKey = (expiresAt, room) => `exp/${String(expiresAt).padStart(15, '0')}/${room}`;

async function sha256(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function loadMeta(bucket, room) {
  const head = await bucket.head(metaKey(room));
  if (!head) return null;
  const m = head.customMetadata || {};
  return {
    expiresAt: Number(m.expiresAt) || 0,
    createdAt: Number(m.createdAt) || 0,
    totalChunks: Number(m.totalChunks) || 0,
    totalBytes: Number(m.totalBytes) || 0,
    tokenHash: m.tokenHash || '',
  };
}

async function deleteRoom(bucket, room, expiresAt) {
  let cursor;
  do {
    const list = await bucket.list({ prefix: `rooms/${room}/`, cursor });
    if (list.objects.length) await bucket.delete(list.objects.map((o) => o.key));
    cursor = list.truncated ? list.cursor : undefined;
  } while (cursor);
  if (expiresAt) await bucket.delete(expKey(expiresAt, room));
}

async function countChunks(bucket, room) {
  let count = 0;
  let cursor;
  do {
    const list = await bucket.list({ prefix: `rooms/${room}/c/`, cursor });
    count += list.objects.length;
    cursor = list.truncated ? list.cursor : undefined;
  } while (cursor);
  return count;
}

async function sweep(bucket) {
  const now = Date.now();
  const list = await bucket.list({ prefix: 'exp/', limit: 20 });
  for (const obj of list.objects) {
    const [, ts, room] = obj.key.split('/');
    if (Number(ts) > now) break;
    const meta = await loadMeta(bucket, room);
    if (!meta || meta.expiresAt <= now) await deleteRoom(bucket, room);
    await bucket.delete(obj.key);
  }
}

async function authorize(request, meta) {
  const token = request.headers.get('x-owner-token') || '';
  return TOKEN_RE.test(token) && (await sha256(token)) === meta.tokenHash;
}

async function createRoom({ request, bucket, room, cfg, waitUntil }) {
  const token = request.headers.get('x-owner-token') || '';
  const totalBytes = Number(request.headers.get('x-total-bytes'));
  const totalChunks = Number(request.headers.get('x-total-chunks'));
  if (!TOKEN_RE.test(token)) return json({ error: 'bad-token' }, 400);
  if (!Number.isSafeInteger(totalBytes) || totalBytes < 0) return json({ error: 'bad-size' }, 400);
  if (totalBytes > cfg.maxBytes) return json({ error: 'too-large', maxBytes: cfg.maxBytes }, 413);
  if (totalChunks !== Math.ceil(totalBytes / CHUNK_SIZE)) return json({ error: 'bad-chunks' }, 400);

  const existing = await loadMeta(bucket, room);
  if (existing && existing.expiresAt > Date.now()) return json({ error: 'exists' }, 409);
  if (existing) await deleteRoom(bucket, room, existing.expiresAt);

  const body = await request.arrayBuffer();
  if (!body.byteLength || body.byteLength > MAX_MANIFEST_BYTES) return json({ error: 'bad-manifest' }, 413);

  const now = Date.now();
  const expiresAt = now + cfg.ttlMs;
  await bucket.put(metaKey(room), body, {
    customMetadata: {
      createdAt: String(now),
      expiresAt: String(expiresAt),
      totalBytes: String(totalBytes),
      totalChunks: String(totalChunks),
      tokenHash: await sha256(token),
    },
  });
  await bucket.put(expKey(expiresAt, room), '');
  waitUntil(sweep(bucket).catch(() => {}));
  return json({ expiresAt, ttlMinutes: cfg.ttlMinutes }, 201);
}

async function getRoom({ bucket, room, meta }) {
  const obj = await bucket.get(metaKey(room));
  if (!obj) return json({ error: 'not-found' }, 404);
  return new Response(obj.body, {
    headers: {
      'content-type': 'application/octet-stream',
      'cache-control': 'no-store',
      'x-expires-at': String(meta.expiresAt),
      'x-total-chunks': String(meta.totalChunks),
      'x-uploaded-chunks': String(await countChunks(bucket, room)),
    },
  });
}

async function touchRoom({ bucket, room, meta, cfg }) {
  const now = Date.now();
  const target = Math.min(now + cfg.ttlMs, meta.createdAt + MAX_LIFETIME_MS);
  if (target - meta.expiresAt < Math.max(60_000, cfg.ttlMs / 10)) {
    return json({ expiresAt: meta.expiresAt });
  }
  const obj = await bucket.get(metaKey(room));
  if (!obj) return json({ error: 'not-found' }, 404);
  await bucket.put(metaKey(room), await obj.arrayBuffer(), {
    customMetadata: { ...obj.customMetadata, expiresAt: String(target) },
  });
  await bucket.put(expKey(target, room), '');
  await bucket.delete(expKey(meta.expiresAt, room));
  return json({ expiresAt: target });
}

async function putChunk({ request, bucket, room, meta, n }) {
  if (!(await authorize(request, meta))) return json({ error: 'forbidden' }, 403);
  if (n >= meta.totalChunks) return json({ error: 'bad-chunk' }, 400);
  const body = await request.arrayBuffer();
  if (!body.byteLength || body.byteLength > CHUNK_SIZE + CHUNK_OVERHEAD) {
    return json({ error: 'bad-chunk-size' }, 413);
  }
  await bucket.put(chunkKey(room, n), body);
  return json({ ok: true }, 201);
}

async function getChunk({ bucket, room, n }) {
  const obj = await bucket.get(chunkKey(room, n));
  if (!obj) return json({ error: 'not-found' }, 404);
  return new Response(obj.body, {
    headers: { 'content-type': 'application/octet-stream', 'cache-control': 'no-store' },
  });
}

export async function onRequest({ request, env, params, waitUntil }) {
  const cfg = settings(env);
  const bucket = env.RELAY;
  const path = [].concat(params.path || []);
  const method = request.method;

  if (path.length === 1 && path[0] === 'config') {
    return json({
      enabled: Boolean(bucket),
      ttlMinutes: cfg.ttlMinutes,
      maxBytes: cfg.maxBytes,
      chunkSize: CHUNK_SIZE,
    });
  }
  if (!bucket) return json({ error: 'relay-disabled' }, 503);

  const [room, sub] = path;
  if (!room || !ROOM_RE.test(room) || path.length > 2) return json({ error: 'not-found' }, 404);

  if (path.length === 1 && method === 'POST') {
    return createRoom({ request, bucket, room, cfg, waitUntil });
  }

  const meta = await loadMeta(bucket, room);
  if (!meta) return json({ error: 'not-found' }, 404);
  if (meta.expiresAt <= Date.now()) {
    waitUntil(deleteRoom(bucket, room, meta.expiresAt).catch(() => {}));
    return json({ error: 'expired' }, 404);
  }

  const ctx = { request, bucket, room, meta, cfg };
  if (path.length === 1) {
    if (method === 'GET') return getRoom(ctx);
    if (method === 'DELETE') {
      if (!(await authorize(request, meta))) return json({ error: 'forbidden' }, 403);
      await deleteRoom(bucket, room, meta.expiresAt);
      return new Response(null, { status: 204 });
    }
    return json({ error: 'method-not-allowed' }, 405);
  }

  if (sub === 'touch' && method === 'POST') return touchRoom(ctx);

  if (/^\d{1,7}$/.test(sub)) {
    const n = Number(sub);
    if (method === 'PUT') return putChunk({ ...ctx, n });
    if (method === 'GET') return getChunk({ ...ctx, n });
    return json({ error: 'method-not-allowed' }, 405);
  }

  return json({ error: 'not-found' }, 404);
}
