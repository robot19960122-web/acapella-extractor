"use client";

import { useEffect, useRef, useState } from "react";
import { Dropzone, PrimaryAction, ToolFrame } from "@/components/Layout";
import * as pcm from "@/lib/audio-pcm";
import { isolateSong, type VocalProgress } from "@/lib/vocal-job";
import type { UiStrings } from "@/lib/ui-strings";
import { track } from "@/lib/shipsite-events";

type Result = { url: string; wave: string; duration: number; filename: string };

function clock(seconds: number) {
  const total = Math.floor(seconds);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

export function VocalTool({ t, maxBytes, maxSeconds }: { t: UiStrings; maxBytes: number; maxSeconds: number }) {
  const input = useRef<HTMLInputElement>(null);
  const audio = useRef<HTMLAudioElement>(null);
  const output = useRef<HTMLDivElement>(null);
  const job = useRef<AbortController | null>(null);
  const url = useRef<string | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [over, setOver] = useState(false);
  const [progress, setProgress] = useState<VocalProgress | null>(null);
  const [error, setError] = useState("");
  const [result, setResult] = useState<Result | null>(null);
  const [playing, setPlaying] = useState(false);
  const [position, setPosition] = useState(0);
  const [playError, setPlayError] = useState(false);
  const busy = progress !== null;

  useEffect(() => () => {
    job.current?.abort();
    if (url.current) URL.revokeObjectURL(url.current);
  }, []);

  useEffect(() => {
    const node = output.current;
    if (result && node && node.getBoundingClientRect().bottom > window.innerHeight) node.scrollIntoView({ block: "nearest" });
  }, [result]);

  function clearResult() {
    audio.current?.pause();
    if (url.current) URL.revokeObjectURL(url.current);
    url.current = null;
    setResult(null);
    setPlaying(false);
    setPosition(0);
    setPlayError(false);
  }

  function select(next: File | undefined) {
    if (!next || job.current) return;
    clearResult();
    setFile(null);
    setError("");
    if (!/\.(wav|mp3)$/i.test(next.name) || !next.size) setError("unsupported_format");
    else if (next.size > maxBytes) setError("size_limit");
    else {
      setFile(next);
      track("file_pick", { format: /\.wav$/i.test(next.name) ? "wav" : "mp3" });
    }
  }

  async function run() {
    if (job.current) return;
    if (!file) { input.current?.focus(); return; }
    const controller = new AbortController();
    job.current = controller;
    track("tool_job", { operation: "isolate-vocals", lane: "device" });
    setError("");
    clearResult();
    try {
      const stem = await isolateSong(file, maxSeconds, controller.signal, setProgress);
      controller.signal.throwIfAborted();
      const blob = pcm.waveBlob(stem.left, stem.right);
      const peaks = pcm.audioPeaks(stem.left, stem.right, 180);
      const wave = peaks.map((peak, i) => {
        const x = (i + 0.5) * 720 / peaks.length;
        const h = Math.max(0.6, peak * 30);
        return `M${x.toFixed(2)} ${32 - h}v${2 * h}`;
      }).join(" ");
      url.current = URL.createObjectURL(blob);
      setResult({ url: url.current, wave, duration: stem.duration, filename: `${file.name.replace(/\.[^.]+$/, "")}-vocals.wav` });
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "separation_failed");
    } finally {
      if (job.current === controller) { job.current = null; setProgress(null); }
    }
  }

  const errorText = error === "unsupported_format" ? t.badFile : error === "duration_limit" ? t.longFile : error === "size_limit" ? t.bigFile : t.engineError;
  const fraction = progress ? progress.stage === "separating" ? 0.18 + 0.81 * progress.fraction : progress.stage === "loading" ? 0.03 + 0.15 * progress.fraction : 0.01 : 0;
  const stage = progress?.stage === "separating" ? t.separating : progress?.stage === "loading" ? t.loadingModel : t.openingSong;

  return <div data-capability="audio" data-operation="isolate-vocals" className="vocal-workbench">
    <ToolFrame id="tool" label={t.isolate} className="vocal-frame" state={busy ? "working" : result ? "result" : error ? "error" : "idle"} error={error}>
      <div className="ss-tool-body">
        <div className="ss-tool-part ss-stack">
          <div onDragOver={(event) => { event.preventDefault(); if (!busy) setOver(true); }} onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false); }} onDrop={(event) => { event.preventDefault(); setOver(false); select(event.dataTransfer.files[0]); }}>
            <Dropzone over={over} className="vocal-drop" choose={file ? t.changeSong : t.chooseSong} file={<input ref={input} type="file" id="song" name="song" data-input="song" accept=".mp3,.wav,audio/mpeg,audio/wav" disabled={busy} aria-describedby={error ? "song-error" : "song-info"} onChange={(event) => { select(event.currentTarget.files?.[0]); event.currentTarget.value = ""; }} />}>
              <h2 className="text-heading">{t.isolate}</h2>
              <p id="song-info" className="vocal-filename">{file ? file.name : t.dropSong}</p>
              {error ? <p id="song-error" className="vocal-error" role="alert">{errorText}</p> : null}
            </Dropzone>
          </div>
          <PrimaryAction id="start" data-tool-primary aria-disabled={!file || busy} aria-busy={busy} onClick={() => void run()}>{busy ? stage : file ? t.isolate : t.chooseFirst}</PrimaryAction>
          {progress ? <div className="vocal-progress ss-stack">
            <div className="ss-repel"><strong role="status">{stage}</strong><span>{Math.round(fraction * 100)}%</span></div>
            <progress max={100} value={fraction * 100} aria-label={t.progress} />
            <button type="button" className="vocal-text-action" onClick={() => job.current?.abort()}>{t.cancelJob}</button>
          </div> : null}
        </div>
        {result ? <div ref={output} className="ss-tool-part ss-stack vocal-result" data-tool-output data-stem-ready="true" data-state="result" id="stem">
          <div className="ss-repel"><h2 className="text-heading">{t.stem}</h2><span className="text-small">{clock(result.duration)}</span></div>
          <svg data-wave viewBox="0 0 720 64" role="img" aria-label={t.waveform}><path d={result.wave} fill="none" stroke="currentColor" strokeWidth="2" /></svg>
          <audio ref={audio} src={result.url} preload="metadata" onPlaying={() => { if (!playing) track("preview_play"); setPlaying(true); }} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)} onTimeUpdate={(event) => setPosition(event.currentTarget.currentTime)} />
          <div className="vocal-seek"><label htmlFor="stem-seek">{t.seek}</label><input id="stem-seek" type="range" min="0" max={result.duration} step="0.01" value={position} onChange={(event) => { const time = Number(event.currentTarget.value); if (audio.current) audio.current.currentTime = time; setPosition(time); }} /><output htmlFor="stem-seek">{clock(position)}</output></div>
          <div className="ss-cluster">
            <button className="ss-secondary" type="button" aria-label={playing ? t.pauseStem : t.playStem} data-playing={playing || undefined} onClick={() => { const player = audio.current; if (!player) return; setPlayError(false); if (player.paused) void player.play().catch(() => setPlayError(true)); else player.pause(); }}>{playing ? t.pauseStem : t.playStem}</button>
            <a className="vocal-export" href={result.url} download={result.filename} data-shipsite-export="wav">{t.exportWav}</a>
          </div>
          {playError ? <p role="alert" className="vocal-error">{t.playError}</p> : null}
        </div> : null}
      </div>
    </ToolFrame>
  </div>;
}
