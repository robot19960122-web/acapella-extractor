// Build-only artifact origin. The browser loads all assets from this site's own origin.
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const engineOutput = fileURLToPath(new URL('../dist/engine/htdemucs/', import.meta.url));
const engineOrigin = 'https://pub-d3e325056d99436a8616dd3a3260317b.r2.dev/htdemucs-v1/';
const transientCodes = new Set([
  'EAI_AGAIN', 'ECONNABORTED', 'ECONNREFUSED', 'ECONNRESET', 'EHOSTUNREACH',
  'ENETUNREACH', 'EPIPE', 'ETIMEDOUT', 'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'UND_ERR_RES_CONTENT_LENGTH_MISMATCH',
]);

export async function withDownloadDeadline(run, timeoutMs = 5 * 60_000) {
  const controller = new AbortController();
  const { signal } = controller;
  const cancel = reason => controller.abort(reason);
  const expired = new Error('Model download stage deadline exceeded');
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

export async function downloadVerified(url, {
  budget, sha256, bytes, maxBytes = bytes, fetcher = fetch, credentials,
  stallMs = 45_000, backoffMs = 800, range,
}) {
  for (let attempt = 1; ; attempt++) {
    budget.remaining();
    const idle = new AbortController();
    const stalled = new Error('Model download stalled without progress');
    const signal = AbortSignal.any([budget.signal, idle.signal]);
    let timer, reader, retryable = false;
    function progress() {
      clearTimeout(timer);
      timer = setTimeout(() => idle.abort(stalled), stallMs);
    }
    async function receive(operation) {
      try {
        return await operation();
      } catch (error) {
        const code = error.cause?.code ?? error.code;
        retryable = transientCodes.has(code) || (error instanceof TypeError && !code);
        throw error;
      }
    }
    try {
      progress(); // Bound the wait for headers as well as gaps between body chunks.
      const headers = range ? { Range: `bytes=${range.start}-${range.end}`, 'Accept-Encoding': 'identity' } : undefined;
      const response = await receive(() => fetcher(url, { signal, credentials, headers }));
      budget.remaining();
      signal.throwIfAborted();
      if (!response.ok) {
        retryable = response.status === 408 || response.status === 429 || response.status >= 500;
        throw Error(`HTTP ${response.status}`);
      }
      if (!response.body) throw Error('Missing response body');
      const length = response.headers.get('content-length');
      const encoded = response.headers.get('content-encoding');
      if (range && (response.status !== 206 || (encoded && encoded !== 'identity') ||
          response.headers.get('content-range') !== `bytes ${range.start}-${range.end}/${range.total}`)) {
        throw Error('Invalid model byte range');
      }
      // fetch may decode a body whose Content-Length describes compressed bytes.
      if (bytes !== undefined && (!encoded || encoded === 'identity') && length !== null && Number(length) !== bytes) {
        throw Error('Size check failed');
      }
      progress();
      reader = response.body.getReader();
      const chunks = [];
      const digest = createHash('sha256');
      let size = 0;
      while (true) {
        budget.remaining();
        signal.throwIfAborted();
        const chunk = await receive(() => reader.read());
        budget.remaining();
        signal.throwIfAborted();
        if (chunk.done) break;
        if (!chunk.value.length) continue;
        progress();
        size += chunk.value.length;
        if (size > maxBytes) throw Error('Size check failed');
        digest.update(chunk.value);
        chunks.push(chunk.value);
      }
      if ((bytes !== undefined && size !== bytes) || (sha256 !== undefined && digest.digest('hex') !== sha256)) {
        throw Error('Size or SHA-256 check failed');
      }
      return Buffer.concat(chunks, size);
    } catch (error) {
      budget.remaining();
      if (attempt === 3 || (!retryable && !idle.signal.aborted)) {
        throw idle.signal.aborted ? stalled : error;
      }
    } finally {
      clearTimeout(timer);
      idle.abort(); // Cancel any unread body before backing off or leaving the attempt.
      reader?.releaseLock();
    }
    const delay = Math.min(backoffMs * 2 ** (attempt - 1), 4_000, budget.remaining());
    try {
      await sleep(delay, undefined, { signal: budget.signal });
    } catch (error) {
      budget.signal.throwIfAborted();
      throw error;
    }
  }
}

// The first five pinned shards are 16 MiB each. Independent small transfers
// keep a slow connection from monopolizing the build's download deadline.
const shardBytes = 16 * 1024 * 1024;
const rangeBytes = 256 * 1024;
const maxConcurrentRanges = 80;

function createRangeSlot() {
  let active = 0;
  const waiting = [];
  return async function rangeSlot(run) {
    if (active < maxConcurrentRanges) active++;
    else await new Promise(resolve => waiting.push(resolve));
    try {
      return await run();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else active--;
    }
  };
}

async function downloadShard(url, { sha256, ...options }, rangeSlot) {
  const parts = await Promise.all(Array.from({ length: shardBytes / rangeBytes }, (_, index) => {
    const start = index * rangeBytes;
    return rangeSlot(() => downloadVerified(url, {
      ...options, bytes: rangeBytes, maxBytes: rangeBytes,
      range: { start, end: start + rangeBytes - 1, total: shardBytes },
    }));
  }));
  const buffer = Buffer.concat(parts, shardBytes);
  if (createHash('sha256').update(buffer).digest('hex') !== sha256) {
    throw Error('SHA-256 check failed');
  }
  return buffer;
}

export async function stageEngine({
  output = engineOutput, origin = engineOrigin, assets, timeoutMs, stallMs, backoffMs, fetcher,
} = {}) {
  const pinnedEngineAssets = JSON.parse(await readFile(new URL('./engine-assets.json', import.meta.url), 'utf8'));
  assets ??= pinnedEngineAssets;
  const rangeSlot = createRangeSlot();
  const entries = Object.entries(assets);
  await mkdir(output, { recursive: true });
  const staging = await mkdtemp(join(output, '.stage-'));
  try {
    await withDownloadDeadline(async budget => {
      const jobs = entries.map(async ([file, sha256]) => {
        try {
          const url = new URL(file, origin);
          const options = { budget, sha256, maxBytes: 25_000_000, stallMs, backoffMs, fetcher };
          let buffer;
          if (sha256 === pinnedEngineAssets[file] && /^weights-[0-4]\.bin$/.test(file)) {
            buffer = await downloadShard(url, options, rangeSlot);
          } else {
            buffer = await downloadVerified(url, options);
          }
          budget.remaining();
          await writeFile(join(staging, file), buffer, { flag: 'wx' });
        } catch (error) {
          throw new Error(`Could not stage ${file}: ${error.message}`, { cause: error });
        }
      });
      try {
        await Promise.all(jobs);
      } catch (error) {
        budget.cancel(error);
        await Promise.allSettled(jobs); // Let in-flight writes finish before removing staging files.
        throw error;
      }
    }, timeoutMs);
    for (const [file] of entries) await rename(join(staging, file), join(output, file));
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
  return entries.length;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const count = await stageEngine();
  console.log(`Verified and staged ${count} Demucs assets.`);
}
