const DAY = 86400000;
const names = new Set(['page_view', 'task_start', 'task_complete', 'task_error', 'tool_job', 'export', 'cta_click', 'purchase', 'file_pick', 'preview_play', 'offer_view']);
const paths = new Set(['/', '/pricing/', '/about/', '/contact/', '/privacy/', '/terms/', '/cookies/', '/refund/']);
const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
const reply = (status, error) => Response.json({ error }, { status, headers });

async function readEvent(request) {
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let text = '', bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return JSON.parse(text + decoder.decode());
    bytes += value.byteLength;
    if (bytes > 2048) { await reader.cancel(); return null; }
    text += decoder.decode(value, { stream: true });
  }
}

export async function events(request, env) {
  if (request.method !== 'POST') return reply(405, 'method_not_allowed');
  const origin = request.headers.get('Origin');
  if ((origin && origin !== new URL(request.url).origin) || request.headers.get('Sec-Fetch-Site') === 'cross-site') return reply(403, 'invalid_origin');
  if (request.headers.get('DNT') === '1' || request.headers.get('Sec-GPC') === '1') return new Response(null, { status: 204, headers });
  if (request.headers.get('Content-Type')?.split(';')[0] !== 'application/json') return reply(415, 'unsupported_media_type');
  let event;
  try { event = await readEvent(request); } catch { return reply(400, 'invalid_event'); }
  if (!names.has(event?.name) || !paths.has(event?.path)) return reply(400, 'invalid_event');
  if (event.name.startsWith('task_') && event.path !== '/') return reply(400, 'invalid_event');
  const sid = typeof event.sid === "string" && /^[a-zA-Z0-9_-]{1,64}$/.test(event.sid) ? event.sid : null;
  const props = {};
  if (event.props?.probe === 1 || event.props?.probe === true || request.headers.has('x-shipsite-qa-visit')) props.probe = 1;
  if (event.name === 'page_view' && event.props?.entrance === true) props.entrance = true;
  if (event.name === 'task_start' && event.props?.retry === true) props.retry = true;
  if (props.probe && env.SHIPSITE_ENVIRONMENT === 'production') return new Response(null, { status: 204, headers });
  const now = Date.now();
  const bucket = Math.floor(now / 3600000);
  const visitor = (env.SHIPSITE_ENVIRONMENT === 'preview' && request.headers.get('x-shipsite-qa-visit')) || request.headers.get('CF-Connecting-IP') || 'unknown';
  // Short-lived abuse counter only; never attach this key to an event.
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${bucket}:${visitor}`));
  const key = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  const id = 'evt_' + crypto.randomUUID().replaceAll('-', '').slice(0, 16);
  try {
    const [, , , write] = await env.DB.batch([
      env.DB.prepare('DELETE FROM site_event_rate WHERE bucket < ?').bind(bucket),
      env.DB.prepare('DELETE FROM shipsite_events WHERE occurred_at < ?').bind(new Date(now - 90 * DAY).toISOString()),
      env.DB.prepare('INSERT INTO site_event_rate (visitor, bucket, hits) VALUES (?, ?, 1) ON CONFLICT DO UPDATE SET hits = min(hits + 1, 121)').bind(key, bucket),
      env.DB.prepare('INSERT INTO shipsite_events (id, name, path, props, occurred_at, sid) SELECT ?, ?, ?, ?, ?, ? WHERE (SELECT hits FROM site_event_rate WHERE visitor = ? AND bucket = ?) <= 120').bind(id, event.name, event.path, JSON.stringify(props), new Date(now).toISOString(), sid, key, bucket),
    ]);
    return write.meta.changes ? new Response(null, { status: 204, headers }) : reply(429, 'rate_limited');
  } catch { return reply(503, 'storage_unavailable'); }
}

export async function resultActivity(request, env) {
  if (request.method !== 'GET') return reply(405, 'method_not_allowed');
  try {
    const now = Date.now();
    const { count } = await env.DB.prepare(`SELECT count(*) AS count FROM shipsite_events
      WHERE name = 'task_complete' AND path = '/' AND occurred_at >= ? AND occurred_at <= ?
      AND NOT coalesce(json_extract(props, '$.probe'), 0) AND NOT coalesce(json_extract(props, '$.test'), 0)`)
      .bind(new Date(now - 7 * DAY).toISOString(), new Date(now).toISOString()).first();
    return Response.json({ count }, { headers });
  } catch { return reply(503, 'storage_unavailable'); }
}
