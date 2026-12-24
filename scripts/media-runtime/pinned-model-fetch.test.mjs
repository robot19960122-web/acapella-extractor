import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { stageEngine } from '../stage-engine.mjs';
import { verifyMediaResources } from '../prepare-media-assets.mjs';

const weight = Buffer.from('0123456789');
const second = Buffer.from('other pinned file');
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const files = { 'weights-0.bin': weight, 'weights-1.bin': second };
const origin = 'https://models.invalid/';

async function fixture(t, options = {}) {
  const root = await mkdtemp(join(tmpdir(), 'pinned-model-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const output = join(root, 'dist', 'engine', 'htdemucs');
  const cache = join(root, '.cache', 'shipsite-media');
  await mkdir(cache, { recursive: true });
  const entries = options.files ?? files;
  const assets = Object.fromEntries(Object.entries(entries).map(([path, bytes]) => [path, sha256(bytes)]));
  return {
    root, output, cache,
    stage: (fetcher, extra) => stageEngine({ output, cache, stagingRoot: root, assets, origin, fetcher, backoffMs: 0, ...extra }),
    seed: (path, bytes) => writeFile(join(cache, assets[path]), bytes),
  };
}

const mediaVersion = 'test-pinned-v1';
const mediaEntries = Object.entries(files).map(([path, bytes]) => ({
  path, url: new URL(path, origin).href, bytes: bytes.length, sha256: sha256(bytes),
}));

function verifyFixtureMedia(cache, fetcher, records) {
  return verifyMediaResources(mediaEntries, {
    cache, fetcher, version: mediaVersion, log: line => records.push(JSON.parse(line.slice('[model] '.length))),
  });
}

function assertVerifiedMedia(records, expectedSources) {
  assert.equal(records.length, mediaEntries.length);
  for (const entry of mediaEntries) {
    const record = records.find(record => record.path === entry.path);
    assert.equal(record.version, mediaVersion);
    assert.equal(record.pinnedUrl, entry.url);
    assert.equal(record.sha256, entry.sha256);
    assert.equal(record.verification, 'verified');
    assert.equal(record.source, expectedSources[entry.path]);
    assert.ok(Number.isInteger(record.elapsedMs) && record.elapsedMs >= 0);
  }
}

test('media preparation downloads a cold manifest, then verifies it again with the network disabled', async t => {
  const { cache } = await fixture(t);
  const cold = [], hot = [];
  const fetchFixture = url => new Response(files[new URL(url).pathname.slice(1)]);
  const result = await verifyFixtureMedia(cache, fetchFixture, cold);
  assert.deepEqual(result, mediaEntries.map(entry => ({ entry, bytes: files[entry.path] })));
  assertVerifiedMedia(cold, { 'weights-0.bin': 'download', 'weights-1.bin': 'download' });
  assert.deepEqual(await verifyFixtureMedia(cache, networkForbidden, hot), result);
  assertVerifiedMedia(hot, { 'weights-0.bin': 'cache', 'weights-1.bin': 'cache' });
});

test('media preparation re-fetches a same-size corrupt entry without downloading the verified entry', async t => {
  const { cache, seed } = await fixture(t);
  await seed('weights-0.bin', Buffer.alloc(weight.length));
  await seed('weights-1.bin', second);
  const records = [];
  await verifyFixtureMedia(cache, url => {
    assert.equal(new URL(url).pathname, '/weights-0.bin');
    return new Response(weight);
  }, records);
  assertVerifiedMedia(records, { 'weights-0.bin': 'download', 'weights-1.bin': 'cache' });
  assert.deepEqual(await readFile(join(cache, sha256(weight))), weight);
});

test('media preparation rejects a manifest when a missing entry cannot be verified', async t => {
  const { cache, seed } = await fixture(t);
  await seed('weights-1.bin', second);
  const records = [];
  await assert.rejects(verifyFixtureMedia(cache, () => new Response(Buffer.alloc(weight.length)), records), /Could not prepare weights-0\.bin/);
  assert.equal(records.length, mediaEntries.length);
  assert.equal(records.find(record => record.path === 'weights-0.bin').verification, 'failed');
  await assert.rejects(access(join(cache, sha256(weight))), { code: 'ENOENT' });
});

const onlyWeight = { files: { 'weights-0.bin': weight } };
const networkForbidden = () => assert.fail('verified cache must not access the network');
const bodyFor = (buffer, start, end = buffer.length - 1, total = buffer.length) => new Response(buffer.subarray(start, end + 1), {
  status: 206, headers: { 'content-range': `bytes ${start}-${end}/${total}` },
});

async function assertNotPublishable({ root, output, cache }) {
  await assert.rejects(access(output), { code: 'ENOENT' });
  assert.equal((await readdir(root)).some(name => name.startsWith('.stage-engine-')), false);
  assert.equal((await readdir(cache)).some(name => name.endsWith('.tmp')), false);
}

test('a complete validated cache stages with network forbidden, even over old output', async t => {
  const f = await fixture(t);
  for (const [path, bytes] of Object.entries(files)) await f.seed(path, bytes);
  await mkdir(f.output, { recursive: true });
  await writeFile(join(f.output, 'obsolete.bin'), weight);
  assert.equal(await f.stage(networkForbidden), 2);
  assert.deepEqual((await readdir(f.output)).sort(), Object.keys(files));
  for (const [path, bytes] of Object.entries(files)) assert.deepEqual(await readFile(join(f.output, path)), bytes);
});

for (const [state, invalid] of [['missing', null], ['truncated', weight.subarray(0, 3)], ['same-size corrupt', Buffer.alloc(weight.length)]]) {
  test(`${state} cache fetches only the invalid entry and repairs the cache`, async t => {
    const f = await fixture(t);
    if (invalid) await f.seed('weights-0.bin', invalid);
    await f.seed('weights-1.bin', second);
    const calls = [];
    await f.stage((url, { headers }) => {
      calls.push([url.pathname, headers.range]);
      return new Response(weight);
    });
    assert.deepEqual(calls, [['/weights-0.bin', undefined]]);
    assert.deepEqual(await readFile(join(f.output, 'weights-0.bin')), weight);
    await f.stage(networkForbidden);
  });
}

test('short initial body resumes only the missing suffix and commits after SHA-256 verification', async t => {
  const f = await fixture(t, onlyWeight);
  const requests = [];
  await f.stage((_url, { headers }) => {
    requests.push(headers.range);
    if (!headers.range) return new Response(weight.subarray(0, 4), { headers: { 'content-length': String(weight.length) } });
    assert.match(headers.range, /^bytes=4-/);
    return bodyFor(weight, 4);
  });
  assert.deepEqual(requests, [undefined, 'bytes=4-9']);
  assert.deepEqual(await readFile(join(f.output, 'weights-0.bin')), weight);
  await f.stage(networkForbidden);
});

test('source failure before any bytes switches to bounded range requests', async t => {
  const large = Buffer.alloc(4 * 1024 * 1024 + 19, 0x63);
  const f = await fixture(t, { files: { 'weights-0.bin': large } });
  const requests = [];
  await f.stage((_url, { headers }) => {
    requests.push(headers.range);
    if (!headers.range) return new Response(null, { status: 503 });
    const [, first, last] = /^bytes=(\d+)-(\d+)$/.exec(headers.range);
    return bodyFor(large, Number(first), Math.min(Number(last), large.length - 1));
  });
  assert.equal(requests.length, 3);
  assert.equal(requests[1], 'bytes=0-4194303');
  assert.equal(requests[2], `bytes=4194304-${large.length - 1}`);
  assert.deepEqual(await readFile(join(f.output, 'weights-0.bin')), large);
});

test('recovery exhaustion invalidates complete old output and leaves no partial publication', async t => {
  const f = await fixture(t);
  await mkdir(f.output, { recursive: true });
  for (const [path, bytes] of Object.entries(files)) await writeFile(join(f.output, path), bytes);
  const requests = [];
  await assert.rejects(f.stage((url, { headers }) => {
    if (url.pathname === '/weights-1.bin') return new Response(second);
    requests.push(headers.range);
    return new Response(null, { status: 503 });
  }), /recovery-exhausted/);
  assert.equal(requests.length, 4);
  assert.equal(requests[0], undefined);
  assert.equal(new Set(requests).size, requests.length);
  await assertNotPublishable(f);
  await assert.rejects(access(join(f.cache, sha256(weight))), { code: 'ENOENT' });
});

for (const [state, response, reason] of [
  ['ignored range', () => new Response(weight), /range-not-honored/],
  ['wrong range offset', () => bodyFor(weight, 3), /invalid-content-range/],
  ['correct range with wrong bytes', () => bodyFor(Buffer.alloc(weight.length), 4), /sha256-mismatch/],
]) {
  test(`${state} cannot commit a partial or corrupt model`, async t => {
    const f = await fixture(t, onlyWeight);
    await assert.rejects(f.stage((_url, { headers }) => headers.range ? response() : new Response(weight.subarray(0, 4), {
      headers: { 'content-length': String(weight.length) },
    })), reason);
    await assertNotPublishable(f);
    assert.deepEqual(await readdir(f.cache), []);
  });
}

test('the shared deadline also bounds a recovery request that never returns headers', async t => {
  const f = await fixture(t, onlyWeight);
  const requests = [];
  await assert.rejects(f.stage((_url, { headers, signal }) => {
    requests.push({ range: headers.range, signal });
    return headers.range ? new Promise(() => {}) : new Response(null, { status: 503 });
  }, { timeoutMs: 150, stallMs: 60_000 }), /deadline exceeded/);
  assert.equal(requests.length, 2);
  assert.match(requests[1].range, /^bytes=0-/);
  assert.equal(requests[1].signal.aborted, true);
  await assertNotPublishable(f);
});
