import { useEffect, useRef } from "react";
import { listen } from "@tauri-apps/api/event";
import { bars, sampleEdges, type EdgeSample } from "./ambient";

interface Props {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  native: boolean;
  onUnavailable: (value: boolean) => void;
}

export function AmbientBars({ videoRef, native, onUnavailable }: Props) {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const area = root.current;
    if (!area) return;
    let disposed = false;
    let last: EdgeSample | null = null;
    let previous: number[] = [];
    onUnavailable(false);
    const update = (sample: EdgeSample | null) => {
      if (disposed) return;
      last = sample;
      const fit = sample && bars(area.clientWidth, area.clientHeight, sample.aspect);
      area.style.visibility = fit ? "visible" : "hidden";
      if (!fit || !sample) return;
      const { vertical, size } = fit;
      const colors = sample.colors.map((v, i) =>
        Math.round((previous[i] ?? v) * 0.45 + v * 0.55));
      previous = colors;
      area.dataset.axis = vertical ? "vertical" : "horizontal";
      area.style.setProperty("--bar-size", size + "px");
      for (let side = 0; side < 2; side++) {
        const offset = (side + (vertical ? 0 : 2)) * 9;
        const stops = [0, 3, 6].map(i => "rgb(" + colors.slice(offset+i, offset+i+3).join(",") + ")");
        const dim = vertical ? (side ? "right" : "left") : (side ? "bottom" : "top");
        const direction = vertical ? "bottom" : "right";
        const gradient = "linear-gradient(to " + direction + "," + stops.join(",") + ")";
        const bar = area.children[side] as HTMLElement;
        const paint = "linear-gradient(to " + dim + ",#0004,#000b)," + gradient;
        if (!bar.style.background || bar.dataset.front === "true") {
          bar.style.background = paint;
          bar.dataset.front = "false";
        } else {
          bar.style.setProperty("--wash", paint);
          bar.dataset.front = "true";
        }
      }
    };
    let resize = () => update(last);
    const observer = new ResizeObserver(() => resize());
    observer.observe(area);
    const clean = () => { disposed = true; observer.disconnect(); };
    if (native) {
      const subscription = listen<EdgeSample | null>("mpv-ambient", event => {
        if (disposed) return;
        onUnavailable(!event.payload);
        update(event.payload);
      }).catch(() => { if (!disposed) onUnavailable(true); });
      return () => { clean(); void subscription.then(off => off?.()); };
    }

    const video = videoRef.current;
    if (!video) return clean;
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 12;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    let timer: number | undefined;
    let failed = false;
    const stop = () => window.clearTimeout(timer);
    const sample = () => {
      stop();
      if (disposed || failed || document.hidden) return;
      if (video.readyState >= 2 && video.videoHeight && !video.seeking) {
        const aspect = video.videoWidth / video.videoHeight;
        if (bars(area.clientWidth, area.clientHeight, aspect)) {
          try {
            if (!ctx) throw Error("Canvas unavailable");
            ctx.drawImage(video, 0, 0, 12, 12);
            update({ aspect, colors: sampleEdges(ctx.getImageData(0, 0, 12, 12).data) });
          } catch {
            failed = true;
            update(null);
            onUnavailable(true);
          }
        } else {
          update(null);
          return;
        }
      }
      if (!video.paused && !video.ended && !failed) timer = window.setTimeout(sample, 1100);
    };
    const events = ["playing", "seeked", "loadeddata", "resize"];
    events.forEach(name => video.addEventListener(name, sample));
    video.addEventListener("pause", stop);
    document.addEventListener("visibilitychange", sample);
    resize = () => {
      stop();
      update(last);
      timer = window.setTimeout(sample, 100);
    };
    return () => {
      clean();
      stop();
      events.forEach(name => video.removeEventListener(name, sample));
      video.removeEventListener("pause", stop);
      document.removeEventListener("visibilitychange", sample);
    };
  }, [native, videoRef, onUnavailable]);
  return <div ref={root} className="pc-ambient" aria-hidden="true"><i /><i /></div>;
}
