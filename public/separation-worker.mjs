// This worker receives decoded samples, never file names or URLs to audio.
// Runtime and checkpoint are separately staged as same-origin static assets.
const base = '/engine/htdemucs/';
const sampleRate = 44100;
const windowFrames = 7 * sampleRate;
const overlapFrames = sampleRate;
const vocals = 3; // htdemucs four-source order: drums, bass, other, vocals.
let engine;
let busy = false;
let reportInference = () => {};
const send = self.postMessage.bind(self);

// The pinned C++ glue sends progress via the worker's global postMessage.
self.postMessage = (message, ...args) => {
  if (message?.msg === 'PROGRESS_UPDATE') reportInference(message.data);
  else if (message?.msg !== 'WASM_LOG') send(message, ...args);
};

function progress(stage, fraction) {
  send({ type: 'progress', stage, fraction });
}

async function get(path) {
  const response = await fetch(base + path, { credentials: 'same-origin' });
  if (!response.ok) throw new Error('Engine asset unavailable');
  return response;
}

async function loadEngine() {
  progress('loading', 0);
  const manifest = await (await get('manifest.json')).json();
  if (!Array.isArray(manifest.parts) || !manifest.parts.length || !Number.isSafeInteger(manifest.bytes) || manifest.bytes <= 0) throw new Error('Invalid model manifest');
  const { default: createEngine } = await import(base + 'demucs.mjs');
  const wasm = await (await get('demucs.wasm')).arrayBuffer();
  const instance = await createEngine({ wasmBinary: new Uint8Array(wasm) });
  const pointer = instance._malloc(manifest.bytes);
  if (!pointer) throw new Error('Insufficient model memory');
  try {
    let written = 0;
    for (const part of manifest.parts) {
      if (!/^weights-\d+\.bin$/.test(part.path)) throw new Error('Invalid model part');
      const bytes = await (await get(part.path)).arrayBuffer();
      const digest = await crypto.subtle.digest('SHA-256', bytes);
      const hex = Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, '0')).join('');
      if (hex !== part.sha256 || written + bytes.byteLength > manifest.bytes) throw new Error('Invalid model bytes');
      instance.HEAPU8.set(new Uint8Array(bytes), pointer + written);
      written += bytes.byteLength;
      progress('loading', 0.9 * written / manifest.bytes);
    }
    if (written !== manifest.bytes) throw new Error('Incomplete model');
    instance._modelInit(pointer, written);
    return instance;
  } finally {
    instance._free(pointer);
  }
}

function separate(instance, left, right) {
  const length = left.length;
  const stride = windowFrames - overlapFrames;
  const outLeft = new Float32Array(length);
  const outRight = new Float32Array(length);
  const input = [];
  const output = [];
  const allocate = () => {
    const pointer = instance._malloc(Math.min(length, windowFrames) * Float32Array.BYTES_PER_ELEMENT);
    if (!pointer) throw new Error('Insufficient separation memory');
    return pointer;
  };
  let lastProgress = 0;
  try {
    for (let i = 0; i < 2; i++) input.push(allocate());
    for (let i = 0; i < 8; i++) output.push(allocate());
    progress('separating', 0);
    for (let start = 0; start < length; start += stride) {
      const size = Math.min(windowFrames, length - start);
      const end = start + size;
      instance.HEAPF32.set(left.subarray(start, end), input[0] >>> 2);
      instance.HEAPF32.set(right.subarray(start, end), input[1] >>> 2);
      reportInference = (value) => {
        if (!Number.isFinite(value)) return;
        const fraction = (start + Math.min(1, Math.max(0, value)) * Math.min(stride, size)) / length;
        if (fraction - lastProgress >= 0.001) {
          lastProgress = fraction;
          progress('separating', fraction);
        }
      };
      // Slots 4–6 are unused by this four-source checkpoint.
      instance._modelDemixSegment(input[0], input[1], size, ...output, 0, 0, 0, 0, 0, 0, false);
      const heap = instance.HEAPF32;
      const leftIndex = output[vocals * 2] >>> 2;
      const rightIndex = output[vocals * 2 + 1] >>> 2;
      for (let i = 0; i < size; i++) {
        const blend = start && i < overlapFrames ? i / overlapFrames : 1;
        const at = start + i;
        outLeft[at] += (heap[leftIndex + i] - outLeft[at]) * blend;
        outRight[at] += (heap[rightIndex + i] - outRight[at]) * blend;
      }
      if (end === length) break;
    }
    return [outLeft.buffer, outRight.buffer];
  } finally {
    reportInference = () => {};
    for (const pointer of [...input, ...output]) instance._free(pointer);
  }
}

self.addEventListener('message', async ({ data }) => {
  if (busy || data?.type !== 'separate') return;
  busy = true;
  try {
    const left = new Float32Array(data.left);
    const right = new Float32Array(data.right);
    if (!left.length || right.length !== left.length) throw new Error('Invalid decoded audio');
    engine ??= await loadEngine();
    const [vocalsLeft, vocalsRight] = separate(engine, left, right);
    progress('separating', 1);
    send({ type: 'result', left: vocalsLeft, right: vocalsRight }, [vocalsLeft, vocalsRight]);
  } catch {
    engine = undefined;
    send({ type: 'error', code: 'separation_failed' });
  } finally {
    busy = false;
  }
});
