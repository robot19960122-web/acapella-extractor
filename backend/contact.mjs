export async function contact(request, env) {
  const reply = (status, error) => Response.json(error ? { ok: false, error } : { ok: true }, { status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
  if (request.method !== 'POST') return reply(405, 'method_not_allowed');
  const origin = request.headers.get('Origin');
  if (origin && origin !== new URL(request.url).origin) return reply(403, 'invalid_origin');
  if (!request.headers.get('Content-Type')?.startsWith('application/json')) return reply(415, 'unsupported_media_type');
  let data;
  try {
    const reader = request.body.getReader();
    const decoder = new TextDecoder();
    let text = '', size = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 32768) { await reader.cancel(); return reply(413, 'message_too_large'); }
      text += decoder.decode(value, { stream: true });
    }
    data = JSON.parse(text + decoder.decode());
  } catch { return reply(400, 'invalid_message'); }
  const field = (key) => typeof data?.[key] === 'string' ? data[key].trim() : '';
  const name = field('name'), email = field('email'), message = field('message');
  if (name.length > 120 || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !message || message.length > 5000) return reply(400, 'invalid_message');
  const bucket = Math.floor(Date.now() / 3600000);
  const qaVisit = env.SHIPSITE_ENVIRONMENT === 'preview' && request.headers.get('x-shipsite-qa-visit');
  const visitorId = qaVisit || request.headers.get('CF-Connecting-IP') || 'unknown';
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${bucket}:${visitorId}`));
  const visitor = Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
  try {
    const [, counter] = await env.DB.batch([
      env.DB.prepare('DELETE FROM contact_rate WHERE bucket < ?').bind(bucket),
      env.DB.prepare('INSERT INTO contact_rate (visitor, bucket, hits) VALUES (?, ?, 1) ON CONFLICT(visitor) DO UPDATE SET hits = hits + 1 RETURNING hits').bind(visitor, bucket),
    ]);
    if (counter.results[0].hits > 5) return reply(429, 'rate_limited');
    const id = 'msg_' + crypto.randomUUID().replaceAll('-', '').slice(0, 16);
    await env.DB.prepare('INSERT INTO shipsite_contact_messages (id, path, payload, created_at) VALUES (?, ?, ?, ?)').bind(id, '/contact/', JSON.stringify({ name, email, message }), new Date().toISOString()).run();
    return reply(200);
  } catch { return reply(503, 'storage_unavailable'); }
}
