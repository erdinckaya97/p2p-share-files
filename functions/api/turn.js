// Optional: short-lived Cloudflare Realtime TURN credentials so peers behind
// strict NATs can still connect. Enabled only when both secrets are set.
const json = (data) =>
  new Response(JSON.stringify(data), {
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });

export async function onRequestGet({ env }) {
  if (!env.TURN_KEY_ID || !env.TURN_KEY_API_TOKEN) return json({ iceServers: [] });
  try {
    const res = await fetch(
      `https://rtc.live.cloudflare.com/v1/turn/keys/${env.TURN_KEY_ID}/credentials/generate`,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${env.TURN_KEY_API_TOKEN}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ ttl: 4 * 60 * 60 }),
      },
    );
    if (!res.ok) return json({ iceServers: [] });
    const data = await res.json();
    return json({ iceServers: [].concat(data.iceServers || []).filter(Boolean) });
  } catch {
    return json({ iceServers: [] });
  }
}
