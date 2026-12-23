import { createHash, randomUUID } from 'node:crypto';
import { readFile, open, mkdir, readdir, lstat, realpath, rename, rm, unlink } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import ts from 'typescript';
import manifest from './media-runtime/manifest.json' with { type: 'json' };
import { verifiedCachedFile, withDownloadDeadline } from './stage-engine.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const here = dirname(fileURLToPath(import.meta.url));
function importsRuntime(source, path, root) {
  const tree = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  let selected = false;
  const matches = specifier => {
    const target = specifier.startsWith('@/') ? resolve(root, specifier.slice(2)) : specifier.startsWith('.') ? resolve(dirname(path), specifier) : '';
    return target.replace(/\.[cm]?[jt]s$/, '') === join(root, 'lib', 'media-transcription');
  };
  function visit(node) {
    if ((ts.isImportDeclaration(node) && !node.importClause?.isTypeOnly || ts.isExportDeclaration(node) && !node.isTypeOnly) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier) && matches(node.moduleSpecifier.text)) selected = true;
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && node.arguments.length === 1 && ts.isStringLiteral(node.arguments[0]) && matches(node.arguments[0].text)) selected = true;
    ts.forEachChild(node, visit);
  }
  visit(tree); return selected;
}

async function used(directory, root) {
  const info = await lstat(directory).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
  if (!info || info.isSymbolicLink() || !info.isDirectory()) return false;
  for (const entry of await readdir(directory, { withFileTypes: true }).catch(error => { if (error.code === 'ENOENT') return []; throw error; })) {
    if (entry.isSymbolicLink() || ['node_modules', '.git', '.next', '.cache', 'dist', 'out'].includes(entry.name)) continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory() && await used(path, root)) return true;
    if (entry.isFile() && /\.[cm]?[jt]sx?$/.test(entry.name) && path !== join(root, 'lib', 'media-transcription.ts') && importsRuntime(await readFile(path, 'utf8'), path, root)) return true;
  }
  return false;
}

async function ownedDirectory(root, path) {
  const suffix = relative(root, path);
  if (suffix.startsWith('..') || resolve(root, suffix) !== path) throw Error('Media path outside project');
  let current = root;
  for (const part of suffix.split(sep).filter(Boolean)) {
    current = join(current, part);
    await mkdir(current).catch(error => { if (error.code !== 'EEXIST') throw error; });
    const info = await lstat(current);
    if (info.isSymbolicLink() || !info.isDirectory()) throw Error('Media directory must not be a symlink');
  }
}

async function writeOwned(root, path, bytes) {
  await ownedDirectory(root, dirname(path));
  const info = await lstat(path).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
  if (info && (!info.isFile() || info.isSymbolicLink())) throw Error('Media output must be a regular file');
  const temporary = `${path}.${randomUUID()}.tmp`;
  const file = await open(temporary, 'wx');
  try {
    try { await file.writeFile(bytes); } finally { await file.close(); }
    await rename(temporary, path);
  } finally {
    await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; });
  }
}

export async function verifiedResource(entry, cache, fetcher = fetch, budget) {
  try {
    return await verifiedCachedFile(entry, { cache, fetcher, budget });
  } catch (error) {
    throw new Error(`Could not prepare ${entry.path}: ${error.message}`, { cause: error });
  }
}

export async function verifyMediaResources(entries, { cache, fetcher = fetch, version, log = console.log }) {
  // Start large downloads first so they get the most time within the shared
  // deadline. Keep the original manifest order for output and the receipt.
  const states = entries.map(entry => ({ entry, source: 'not-attempted' }));
  const queue = [...states].sort((a, b) => b.entry.bytes - a.entry.bytes);
  let next = 0;
  let failure;
  function report(state, verification) {
    if (state.reported) return;
    state.reported = true;
    log(`[model] ${JSON.stringify({
      event: 'media-resource', version, path: state.entry.path, pinnedUrl: state.entry.url,
      sha256: state.entry.sha256, source: state.source, verification,
      elapsedMs: state.started === undefined ? 0 : Math.round(performance.now() - state.started),
    })}`);
  }
  try {
    return await withDownloadDeadline(async budget => {
      async function worker() {
        while (!failure && next < queue.length) {
          const state = queue[next++];
          state.started = performance.now();
          state.source = 'cache';
          try {
            state.bytes = await verifiedResource(state.entry, cache, (...args) => {
              state.source = 'download';
              return fetcher(...args);
            }, budget);
          } catch (error) {
            failure ??= error;
            report(state, 'failed');
            return;
          }
          report(state, 'verified');
        }
      }
      await Promise.all(Array.from({ length: Math.min(4, queue.length) }, worker));
      if (failure) throw failure;
      return states.map(({ entry, bytes }) => ({ entry, bytes }));
    });
  } finally {
    // Include queued and still-running entries if the shared deadline expires.
    for (const state of states) report(state, 'not-verified');
  }
}

export async function prepareMediaAssets(project = process.cwd(), fetcher = fetch) {
  const root = await realpath(project);
  const selected = (await Promise.all(['app', 'components', 'lib'].map(name => used(join(root, name), root)))).some(Boolean);
  const output = join(root, 'public', '__shipsite', 'media');
  const cache = join(root, '.cache', 'shipsite-media');
  const previous = await lstat(output).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
  if (previous) {
    // This reserved subtree contains generated files only. Never trust an old
    // receipt to say which leftovers are safe, including after an interrupted run.
    await ownedDirectory(root, dirname(output));
    await rm(output, { recursive: true, force: true });
  }
  if (!selected) return { prepared: false, reason: 'No media-transcription imports' };
  await ownedDirectory(root, cache);
  const ready = join(output, 'ready.json');
  const written = [], compressedAssets = [];
  async function writeAsset(path, bytes, compress = false) {
    if (bytes.length > 25 * 1024 * 1024) throw Error('Media static asset exceeds deployment limit');
    if (compress) {
      const compressed = gzipSync(bytes);
      compressedAssets.push({ path: manifest.basePath + path, bytes: bytes.length, sha256: hash(bytes), compressed: { path: manifest.basePath + path + '.gz', bytes: compressed.length, sha256: hash(compressed) } });
      path += '.gz'; bytes = compressed;
    }
    await writeOwned(root, join(output, path), bytes);
    written.push({ path, bytes: bytes.length, sha256: hash(bytes) });
  }
  const start = performance.now();
  let verifiedAll = false;
  const resources = await verifyMediaResources(manifest.resources, { cache, fetcher, version: manifest.runtimeId }).then(result => {
    verifiedAll = true;
    return result;
  }).finally(() => {
    console.log(`[model] ${JSON.stringify({ event: 'media-prepare', elapsedMs: Math.round(performance.now() - start), reason: verifiedAll ? 'all-resources-verified' : 'failed' })}`);
  });
  for (let { entry, bytes } of resources) {
    if (entry.transform === 'browser-imports') {
      let source = bytes.toString('utf8');
      for (const [from, to] of [['onnxruntime-web/webgpu', './ort.webgpu.mjs'], ['onnxruntime-common', './common/index.js']]) {
        const token = JSON.stringify(from);
        if (source.split(token).length !== 2) throw Error(`Unexpected pinned browser import: ${from}`);
        source = source.replace(token, JSON.stringify(to));
      }
      bytes = Buffer.from(source);
    }
    if (entry.transform === 'model-parts') {
      const parts = [];
      for (let offset = 0, index = 0; offset < bytes.length; offset += manifest.partBytes, index++) {
        const part = bytes.subarray(offset, offset + manifest.partBytes), path = `models/parts/${entry.sha256}-${index}.bin`;
        await writeAsset(path, part, true);
        parts.push({ path: manifest.basePath + path, bytes: part.length, sha256: hash(part) });
      }
      const descriptor = { path: manifest.basePath + entry.path, bytes: entry.bytes, sha256: entry.sha256, parts };
      const descriptorBytes = Buffer.from(`export default ${JSON.stringify(descriptor)};\n`);
      await writeOwned(root, join(output, 'model-parts.mjs'), descriptorBytes);
      written.push({ path: 'model-parts.mjs', bytes: descriptorBytes.length, sha256: hash(descriptorBytes) });
    } else {
      await writeAsset(entry.path, bytes, /\.(json|wasm|onnx)$/.test(entry.path));
    }
  }
  await writeAsset('compressed-assets.mjs', Buffer.from(`export default ${JSON.stringify(compressedAssets)};\n`));
  for (const name of ['worker.mjs', 'pinned-assets-fetch.mjs', 'pinned-model-fetch.mjs', 'transcript-highlights.mjs', 'NOTICE.txt']) {
    const bytes = await readFile(join(here, 'media-runtime', name));
    await writeOwned(root, join(output, name), bytes);
    written.push({ path: name, bytes: bytes.length, sha256: hash(bytes) });
  }
  const result = { prepared: true, runtimeId: manifest.runtimeId, resources: written };
  await writeOwned(root, ready, JSON.stringify(result));
  return result;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = await prepareMediaAssets();
  console.log(result.prepared ? `Media runtime prepared: ${result.resources.length} pinned assets` : 'Media runtime skipped: no media-transcription imports');
}
