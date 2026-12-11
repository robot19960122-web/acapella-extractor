import { decodeSong } from "./audio-pcm";

export type VocalProgress = { stage: "decoding" | "loading" | "separating"; fraction: number };
export type VocalStem = { left: Float32Array; right: Float32Array; duration: number };

type EngineMessage =
  | { type: "progress"; stage: "loading" | "separating"; fraction?: number; progress?: number }
  | { type: "result"; left: ArrayBuffer; right: ArrayBuffer }
  | { type: "error"; code?: string };

export async function isolateSong(file: File, maxSeconds: number, signal: AbortSignal, onProgress: (value: VocalProgress) => void): Promise<VocalStem> {
  signal.throwIfAborted();
  onProgress({ stage: "decoding", fraction: 0 });
  let decoded;
  try {
    decoded = await decodeSong(file, maxSeconds);
  } catch {
    throw new Error("unsupported_format");
  }
  signal.throwIfAborted();
  if (!decoded.channels) throw new Error("duration_limit");
  const { channels: [left, right], duration } = decoded;
  return new Promise((resolve, reject) => {
    const engine = new Worker("/separation-worker.mjs", { type: "module" });
    const release = () => {
      signal.removeEventListener("abort", cancel);
      engine.terminate();
    };
    const fail = (error: unknown) => { release(); reject(error); };
    const cancel = () => fail(signal.reason);
    signal.addEventListener("abort", cancel, { once: true });
    engine.onerror = () => fail(new Error("engine_unavailable"));
    engine.onmessageerror = () => fail(new Error("engine_unavailable"));
    engine.onmessage = ({ data }: MessageEvent<EngineMessage>) => {
      if (data.type === "progress") {
        onProgress({ stage: data.stage, fraction: data.fraction ?? data.progress ?? 0 });
      } else if (data.type === "result") {
        if (!(data.left instanceof ArrayBuffer) || !(data.right instanceof ArrayBuffer) || data.left.byteLength !== data.right.byteLength || !data.left.byteLength || data.left.byteLength % Float32Array.BYTES_PER_ELEMENT) {
          fail(new Error("engine_unavailable"));
          return;
        }
        release();
        resolve({ left: new Float32Array(data.left), right: new Float32Array(data.right), duration });
      } else if (data.type === "error") {
        fail(new Error(data.code ?? "engine_unavailable"));
      }
    };
    try {
      engine.postMessage({ type: "separate", left: left.buffer, right: right.buffer }, [left.buffer, right.buffer]);
    } catch (error) {
      fail(error);
    }
  });
}
