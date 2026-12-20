// Build-only artifact origin. The browser loads all assets from this site's own origin.
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, mkdtemp, open, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const project = fileURLToPath(new URL('../', import.meta.url));
const engineOutput = join(project, 'dist', 'engine', 'htdemucs');
const engineOrigin = 'https://pub-d3e325056d99436a8616dd3a3260317b.r2.dev/htdemucs-v1/';
export const ENGINE_MAX_BYTES = 25_000_000;
const RANGE_BYTES = 4 * 1024 * 1024;
const MIN_RANGE_BYTES = 256 * 1024;
const transientCodes = new Set([
  'EAI_AGAIN', 'ECONNABORTED', 'ECONNREFUSED', 'ECONNRESET', 'EHOSTUNREACH',
  'ENETUNREACH', 'EPIPE', 'ETIMEDOUT', 'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'UND_ERR_RES_CONTENT_LENGTH_MISMATCH',
]);

const elapsed = start => Math.round(performance.now() - start);
const hash = body => createHash('sha256').update(body).digest('hex');
const log = (event, fields) => console.log(`[model] ${JSON.stringify({ event, ...fields })}`);
const missing = error => { if (error.code === 'ENOENT') return null; throw error; };

export async function withDownloadDeadline(run, timeoutMs = 5 * 60_000) {
  const controller = new AbortController();
  const { signal } = controller;
  const cancel = reason => controller.abort(reason);
  const expired = Object.assign(new Error('Model download stage deadline exceeded'), { code: 'MODEL_DEADLINE' });
  const deadline = performance.now() + timeoutMs;
  const timer = setTimeout(() => cancel(expired), timeoutMs);
  function remaining() {
    const ms = deadline - performance.now();
    if (ms <= 0) cancel(expired);
    signal.throwIfAborted();
    return Math.ceil(ms);
  }
  try {
    const result = await run({ signal, remaining, cancel });
    remaining();
    return result;
  } finally {
    clearTimeout(timer);
    cancel();
  }
}

class TransferError extends Error {
  constructor(reason, recoverable = false) {
    super(reason);
    this.recoverable = recoverable;
  }
}

// Bound even a stalled stream read. Native fetch also receives the signal so its
// underlying connection is cancelled; a late response is discarded below.
async function receive(operation, signal) {
  signal.throwIfAborted();
  let onAbort;
  const aborted = new Promise((_, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    return await Promise.race([operation(), aborted]);
  } catch (error) {
    signal.throwIfAborted();
    const code = error?.cause?.code ?? error?.code;
    if (transientCodes.has(code)) throw new TransferError(code, true);
    // Do not print fetch errors or redirect URLs: they can contain credentials.
    throw new TransferError('network-error', error instanceof TypeError && !code);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

async function verifyFile(path, { bytes, sha256 }, maxBytes) {
  const info = await lstat(path).catch(missing);
  if (!info) return { reason: 'missing' };
  if (!info.isFile()) return { reason: 'not-regular' };
  if (!info.size || info.size > maxBytes || (bytes !== undefined && info.size !== bytes)) {
    return { size: info.size, reason: 'size-mismatch' };
  }
  const body = await readFile(path).catch(missing);
  if (!body) return { reason: 'missing' };
  if (body.length !== info.size || hash(body) !== sha256) return { size: body.length, reason: 'sha256-mismatch' };
  return { body, size: body.length, reason: 'verified' };
}

async function downloadToFile(entry, temporary, { budget, maxBytes, fetcher, stallMs, backoffMs, logEvent }) {
  const url = new URL(entry.url);
  const file = await open(temporary, 'wx', 0o600);
  let offset = 0, total = entry.bytes, range = false, width = RANGE_BYTES, failures = 0;
  try {
    while (true) {
      budget.remaining();
      const start = offset;
      const end = Math.min(start + width, total ?? maxBytes) - 1;
      const idle = new AbortController();
      const signal = AbortSignal.any([budget.signal, idle.signal]);
      const started = performance.now();
      let timer, response, reader, received = 0, headersMs, responseOrigin;
      let reason = 'body-complete', recover = false;
      const progress = () => {
        clearTimeout(timer);
        timer = setTimeout(() => idle.abort(new TransferError('stalled', true)), stallMs);
      };
      try {
        const headers = { 'accept-encoding': 'identity' };
        if (range) headers.range = `bytes=${start}-${end}`;
        progress();
        response = await receive(async () => {
          const result = await fetcher(url, { signal, headers, credentials: 'omit' });
          if (signal.aborted) void result.body?.cancel().catch(() => {});
          return result;
        }, signal);
        if (response.url) responseOrigin = new URL(response.url).origin;
        headersMs = elapsed(started);
        budget.remaining();
        const { status } = response;
        if (!response.ok) throw new TransferError(`http-${status}`, status === 408 || status === 429 || status >= 500);
        if (!response.body) throw new TransferError('missing-body');
        const encoding = response.headers.get('content-encoding');
        const identity = !encoding || encoding.toLowerCase() === 'identity';
        const length = response.headers.get('content-length');
        let limit;
        if (range) {
          const parsed = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get('content-range') ?? '');
          if (status !== 206 || !identity || !parsed) throw new TransferError('range-not-honored');
          const [first, last, size] = parsed.slice(1).map(Number);
          if (size > maxBytes || (total !== undefined && size !== total) || first !== start || last < first || last !== Math.min(end, size - 1)) {
            throw new TransferError('invalid-content-range');
          }
          total = size;
          limit = last + 1;
        } else {
          if (status !== 200) throw new TransferError('unexpected-status');
          if (identity && length !== null && total === undefined) {
            if (!/^\d+$/.test(length) || Number(length) <= 0 || Number(length) > maxBytes) throw new TransferError('invalid-content-length');
            total = Number(length);
          }
          limit = total;
        }
        if (identity && length !== null && (!/^\d+$/.test(length) || Number(length) !== limit - start)) {
          throw new TransferError('invalid-content-length');
        }
        progress();
        reader = response.body.getReader();
        while (true) {
          budget.remaining();
          const { done, value } = await receive(() => reader.read(), signal);
          budget.remaining();
          if (done) break;
          if (!value.length) continue;
          received += value.length;
          if (offset + value.length > (limit ?? maxBytes)) throw new TransferError('oversized-body');
          progress();
          // Writes are awaited before another request can append to this file.
          await file.writeFile(value);
          offset += value.length;
        }
        if (limit !== undefined && offset !== limit) throw new TransferError('truncated-body', true);
        if (!range || offset === total) return;
        reason = 'range-complete';
      } catch (error) {
        if (budget.signal.aborted) {
          reason = budget.signal.reason?.code === 'MODEL_DEADLINE' ? 'deadline' : 'cancelled';
          budget.signal.throwIfAborted();
        }
        const failure = idle.signal.aborted ? idle.signal.reason : error;
        reason = failure instanceof TransferError ? failure.message : 'local-io-error';
        if (!(failure instanceof TransferError) || !failure.recoverable) throw failure;
        failures++;
        const nextWidth = range && offset === start ? Math.max(MIN_RANGE_BYTES, Math.floor(width / 2)) : width;
        const nextEnd = Math.min(offset + nextWidth, total ?? maxBytes) - 1;
        if (failures >= 4 || offset >= (total ?? maxBytes) || (range && offset === start && nextEnd === end)) {
          reason += ':recovery-exhausted';
          throw new TransferError(reason);
        }
        width = nextWidth;
        recover = true;
      } finally {
        clearTimeout(timer);
        if (reader) {
          void reader.cancel().catch(() => {});
          reader.releaseLock();
        } else {
          void response?.body?.cancel().catch(() => {});
        }
        idle.abort();
        logEvent(range ? 'recovery' : 'download', {
          source: url.origin, responseOrigin, reached: !!response, status: response?.status ?? null,
          headersMs, bytes: received, offset: start, end: range ? end : undefined,
          retainedBytes: offset, elapsedMs: elapsed(started), reason,
        });
      }
      range = true;
      if (recover) {
        const delay = Math.min(backoffMs * 2 ** (failures - 1), 4_000, budget.remaining());
        if (delay) await sleep(delay, undefined, { signal: budget.signal });
      }
    }
  } finally {
    await file.close();
  }
}

// Cache entries are content-addressed. Even a restored entry must match the
// repository pin before its bytes can be copied into an artifact.
export async function verifiedCachedFile(entry, {
  cache, budget, maxBytes = entry.bytes, fetcher = fetch, stallMs = 45_000, backoffMs = 800,
}) {
  if (!budget) return withDownloadDeadline(scope => verifiedCachedFile(entry, { cache, budget: scope, maxBytes, fetcher, stallMs, backoffMs }));
  const start = performance.now();
  const path = join(cache, entry.sha256);
  const logEvent = (event, fields) => log(event, { file: entry.path, ...fields });
  budget.remaining();
  const cached = await verifyFile(path, entry, maxBytes);
  budget.remaining();
  logEvent(cached.body ? 'cache-hit' : 'cache-miss', { reason: cached.reason, bytes: cached.size ?? 0, elapsedMs: elapsed(start) });
  if (cached.body) return cached.body;

  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await downloadToFile(entry, temporary, { budget, maxBytes, fetcher, stallMs, backoffMs, logEvent });
    budget.remaining();
    const result = await verifyFile(temporary, entry, maxBytes);
    logEvent(result.body ? 'verified' : 'verification-failed', { reason: result.reason, bytes: result.size ?? 0, elapsedMs: elapsed(start) });
    if (!result.body) throw new TransferError(result.reason);
    budget.remaining();
    await rename(temporary, path);
    return result.body;
  } finally {
    // The final cache name is never used for a partial or unverified download.
    await rm(temporary, { force: true });
  }
}

async function ensureDirectory(path) {
  await mkdir(path, { recursive: true });
  if (!(await lstat(path)).isDirectory()) throw new Error('Model directory must not be a symlink');
}

export async function stageEngine({
  output = engineOutput, origin = engineOrigin, assets, timeoutMs, stallMs, backoffMs, fetcher,
  cache = join(project, '.cache', 'shipsite-media'), stagingRoot = project,
} = {}) {
  const start = performance.now();
  let staging, published = false;
  try {
    await ensureDirectory(dirname(dirname(output)));
    await ensureDirectory(dirname(output));
    // The engine owns this entire directory. A failed build must not leave a
    // previously populated directory available as a fallback publication.
    await rm(output, { recursive: true, force: true });
    assets ??= JSON.parse(await readFile(new URL('./engine-assets.json', import.meta.url), 'utf8'));
    const entries = Object.entries(assets).sort(([a], [b]) => Number(b === 'weights-0.bin') - Number(a === 'weights-0.bin'));
    await ensureDirectory(dirname(cache));
    await ensureDirectory(cache);
    // Keep work in progress out of dist. The final rename is on the workspace
    // filesystem and exposes all pinned files at once, or fails closed.
    staging = await mkdtemp(join(stagingRoot, '.stage-engine-'));
    await withDownloadDeadline(async budget => {
      let next = 0;
      const worker = async () => {
        while (next < entries.length) {
          budget.remaining();
          const [path, sha256] = entries[next++];
          try {
            const body = await verifiedCachedFile({ path, sha256, url: new URL(path, origin) }, {
              cache, budget, maxBytes: ENGINE_MAX_BYTES, fetcher, stallMs, backoffMs,
            });
            budget.remaining();
            await writeFile(join(staging, path), body, { flag: 'wx' });
          } catch (error) {
            throw new Error(`Could not stage ${path}: ${error.message}`, { cause: error });
          }
        }
      };
      // Avoid competing for bandwidth with all six weight shards at once.
      const jobs = Array.from({ length: Math.min(3, entries.length) }, worker);
      try {
        await Promise.all(jobs);
      } catch (error) {
        budget.cancel(error);
        await Promise.allSettled(jobs);
        throw error;
      }
    }, timeoutMs);
    await rename(staging, output);
    published = true;
    return entries.length;
  } finally {
    if (staging && !published) await rm(staging, { recursive: true, force: true });
    log('engine-stage', { elapsedMs: elapsed(start), reason: published ? 'complete' : 'failed' });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const count = await stageEngine();
  console.log(`Verified and staged ${count} Demucs assets.`);
}
