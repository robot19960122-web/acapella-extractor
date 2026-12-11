// Build-only artifact origin. The browser loads all assets from this site's own origin.
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';

const output = new URL('../dist/engine/htdemucs/', import.meta.url);
const origin = 'https://pub-d3e325056d99436a8616dd3a3260317b.r2.dev/htdemucs-v1/';
const assets = JSON.parse(await readFile(new URL('./engine-assets.json', import.meta.url), 'utf8'));
await mkdir(output, { recursive: true });
await Promise.all(Object.entries(assets).map(async ([file, digest]) => {
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(new URL(file, origin), { signal: AbortSignal.timeout(90_000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const buffer = Buffer.from(await response.arrayBuffer());
      if (buffer.length > 25_000_000 || createHash('sha256').update(buffer).digest('hex') !== digest) {
        throw new Error('Size or SHA-256 check failed');
      }
      await writeFile(new URL(file, output), buffer);
      break;
    } catch (error) {
      if (attempt === 3) throw new Error(`Could not stage ${file}`, { cause: error });
      await new Promise(resolve => setTimeout(resolve, 800 * attempt));
    }
  }
}));
console.log(`Verified and staged ${Object.keys(assets).length} Demucs assets.`);
