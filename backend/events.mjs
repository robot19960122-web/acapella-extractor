import siteConfig from '../lib/site-config.json';

const mode = siteConfig.runtimePrivacy?.analytics ?? 'aggregate';
const HOUR = 3_600_000;
const MAX_BODY = 4096;
const propKeys = new Set(['format', 'operation', 'target', 'tool', 'duration_ms', 'error', 'code', 'probe', 'tier', 'source', 'lane', 'status', 'ref', 'sfr', 'attempt_id']);
const visitKeys = new Set(['ref', 'sfr', 'attempt_id']);

function reply(status, error) {
  return Response.json(error ? { ok: false, error } : { ok: true }, {
    status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...(status === 405 ? { Allow: 'POST' } : {}) },
  });
}

export async function events(request, env) {
  if (request.method !== 'POST') return reply(405, 'method_not_allowed');
  const origin = request.headers.get('Origin');
  if (request.headers.get('Sec-Fetch-Site') === 'cross-site' || (origin && origin !== new URL(request.url).origin)) return reply(403, 'invalid_origin');
  if (mode === 'none' || request.headers.get('Sec-GPC') === '1' || request.headers.get('DNT') === '1') return reply(200);
  if (request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') return reply(415, 'unsupported_media_type');

  let data;
  try {
    const reader = request.body.getReader();
    const decoder = new TextDecoder();
    let text = '', size = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY) { await reader.cancel(); return reply(413, 'event_too_large'); }
      text += decoder.decode(value, { stream: true });
    }
    data = JSON.parse(text + decoder.decode());
  } catch { return reply(400, 'invalid_event'); }

  const { name, path, props = {}, sid } = data ?? {};
  if (typeof name !== 'string' || !/^[a-z][a-z0-9_]{1,39}$/.test(name) || /^(purchase|refund)$/.test(name)
      || typeof path !== 'string' || !/^\/(?!\/)[a-z\d_./~-]{0,199}$/i.test(path)
      || !props || typeof props !== 'object' || Array.isArray(props) || Object.keys(props).length > 20) return reply(400, 'invalid_event');
  if (mode === 'session' && (typeof sid !== 'string' || !/^[a-f0-9]{16}$/.test(sid))) return reply(400, 'invalid_session');
  const safeProps = Object.fromEntries(Object.entries(props).filter(([key, value]) =>
    propKeys.has(key) && (mode === 'session' || !visitKeys.has(key))
    && (typeof value === 'boolean' || Number.isFinite(value) || (typeof value === 'string' && /^[a-z\d][a-z\d_.:/-]{0,79}$/i.test(value))),
  ));
  const now = Date.now(), bucket = Math.floor(now / HOUR);
  // Keep the network address out of D1; the rate key is discarded after this hour.
  const client = request.headers.get('CF-Connecting-IP') || 'local';
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${bucket}:${client}`));
  const hex = bytes => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  const visitor = hex(new Uint8Array(hash));
  const id = 'evt_' + hex(crypto.getRandomValues(new Uint8Array(8)));
  try {
    const [, , , inserted] = await env.DB.batch([
      env.DB.prepare('DELETE FROM site_event_rate WHERE bucket < ?').bind(bucket),
      env.DB.prepare('DELETE FROM shipsite_events WHERE occurred_at < ?').bind(new Date(now - 90 * 24 * HOUR).toISOString()),
      env.DB.prepare('INSERT INTO site_event_rate (bucket, visitor, hits) VALUES (?, ?, 1) ON CONFLICT(bucket, visitor) DO UPDATE SET hits = hits + 1 WHERE hits < 121').bind(bucket, visitor),
      env.DB.prepare('INSERT INTO shipsite_events (id, name, path, props, occurred_at, sid) SELECT ?, ?, ?, ?, ?, ? FROM site_event_rate WHERE bucket = ? AND visitor = ? AND hits <= 120 RETURNING id')
        .bind(id, name, path, JSON.stringify(safeProps), new Date(now).toISOString(), mode === 'session' ? sid : null, bucket, visitor),
    ]);
    return inserted.results.length ? reply(200) : reply(429, 'rate_limited');
  } catch { return reply(503, 'storage_unavailable'); }
}
