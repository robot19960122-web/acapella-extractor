/** Decode into the model's 44.1 kHz stereo input without uploading the source. */
export async function decodeSong(file: File, maxSeconds: number) {
  const context = new AudioContext({ sampleRate: 44100 });
  try {
    const song = await context.decodeAudioData(await file.arrayBuffer());
    if (song.duration > maxSeconds) return { duration: song.duration, channels: null };
    const left = new Float32Array(song.getChannelData(0));
    const right = new Float32Array(song.getChannelData(song.numberOfChannels > 1 ? 1 : 0));
    return { duration: song.duration, channels: [left, right] as const };
  } finally {
    await context.close();
  }
}

/** Interleaved stereo PCM16 WAV, retaining the exact number of output frames. */
export function waveBlob(left: Float32Array, right: Float32Array, sampleRate = 44100) {
  if (left.length !== right.length) throw new RangeError('Mismatched channel lengths');
  const bytes = left.length * 4;
  const view = new DataView(new ArrayBuffer(44 + bytes));
  const tag = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
  };
  tag(0, 'RIFF');
  view.setUint32(4, 36 + bytes, true);
  tag(8, 'WAVE');
  tag(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 2, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 4, true);
  view.setUint16(32, 4, true);
  view.setUint16(34, 16, true);
  tag(36, 'data');
  view.setUint32(40, bytes, true);
  const quantize = (value: number) => Math.round(Math.max(-1, Math.min(1, value)) * (value < 0 ? 32768 : 32767));
  for (let i = 0; i < left.length; i++) {
    view.setInt16(44 + 4 * i, quantize(left[i]), true);
    view.setInt16(46 + 4 * i, quantize(right[i]), true);
  }
  return new Blob([view.buffer], { type: 'audio/wav' });
}

/** Peak envelope from real channel samples, not an illustrative waveform. */
export function audioPeaks(left: Float32Array, right: Float32Array, bins = 104) {
  return Array.from({ length: Math.min(bins, left.length) }, (_, bin) => {
    const count = Math.min(bins, left.length);
    const start = Math.floor(bin * left.length / count);
    const end = Math.floor((bin + 1) * left.length / count);
    let peak = 0;
    for (let i = start; i < end; i++) peak = Math.max(peak, Math.abs(left[i]), Math.abs(right[i]));
    return Math.min(1, peak);
  });
}
