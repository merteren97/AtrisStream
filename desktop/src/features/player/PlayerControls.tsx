import type { ReactNode } from "react";
import {
  ArrowLeft, Expand, Fullscreen, Headphones, Lock,
  Maximize, Minimize, Pause, Play, RotateCcw, RotateCw, Server, Settings2,
  SkipForward, Subtitles, Volume2, VolumeX,
} from "lucide-react";
import type { PlayerSession, AppPreferences } from "../../types/models";
import type { getTranslations } from "../../lib/i18n";
import "./playerControls.css";

export type Panel = "playback" | "audio" | "servers" | "subtitles";

interface Props {
  session: PlayerSession;
  layout: AppPreferences["playerLayout"];
  t: ReturnType<typeof getTranslations>;
  tr: boolean;
  panel: Panel | null;
  mobile: boolean;
  show: boolean;
  canTransport: boolean;
  paused: boolean;
  muted: boolean;
  fullscreen: boolean;
  cover: boolean;
  volume: number;
  speed: number;
  audio: boolean;
  timeline: ReactNode;
  onPanel: (panel: Panel) => void;
  onExit: () => void;
  onFit?: () => void;
  onLock: () => void;
  onSeek: (seconds: number) => void;
  onNext?: () => void;
  onToggle: () => void;
  onMute: () => void;
  onFullscreen: () => void;
  onVolume: (level: number) => void;
  onSpeed: (speed: number) => void;
}

export function PlayerControls(p: Props) {
  const { t, session, tr, layout } = p;
  const tool = (label: string, icon: ReactNode, action: () => void, cls = "", panel?: Panel) => (
    <button type="button" title={label} aria-label={label} onClick={action}
      aria-expanded={panel ? p.panel === panel : undefined}
      data-panel-trigger={panel} aria-haspopup={panel ? "dialog" : undefined} className={`pc-btn ${cls}`}>
      {icon}
      {cls.includes("named") && <span>{label}</span>}
    </button>
  );
  const title = (
    <div className="pc-title">
      <strong>{session.title}</strong>
      {session.episodeNumber != null && (
        <div>
          <b>{session.seasonNumber != null ? `S${session.seasonNumber}  ` : ""}{tr ? "B" : "E"}{session.episodeNumber}</b>
          {session.episodeTitle && <span>{session.episodeTitle}</span>}
        </div>
      )}
    </div>
  );
  const transport = p.canTransport && (
    <div className="pc-transport">
      {tool(t.player.seekBackward10, <><RotateCcw /><small>10</small></>, () => p.onSeek(-10), "pc-jump")}
      {tool(p.paused ? t.details.play : tr ? "Duraklat" : "Pause",
        p.paused ? <Play fill="currentColor" /> : <Pause fill="currentColor" />, p.onToggle, "pc-play")}
      {tool(t.player.seekForward10, <><RotateCw /><small>10</small></>, () => p.onSeek(10), "pc-jump")}
    </div>
  );
  const next = p.onNext && tool(t.player.nextEpisode, <SkipForward fill="currentColor" />, p.onNext, "pc-next named");
  const sound = (
    <div className="pc-sound">
      {tool(p.muted ? (tr ? "Sesi aç" : "Unmute") : (tr ? "Sessize al" : "Mute"),
        p.muted || !p.volume ? <VolumeX /> : <Volume2 />, p.onMute)}
      {!p.mobile && <input aria-label={tr ? "Ses seviyesi" : "Volume"} type="range" min="0" max="100"
        value={p.muted ? 0 : p.volume} onChange={e => p.onVolume(Number(e.target.value))} />}
    </div>
  );
  const speed = (
    <label className="pc-speed">
      <span>{p.speed}×</span>
      <select value={p.speed} aria-label={tr ? "Oynatma hızı" : "Playback speed"}
        onChange={e => p.onSpeed(Number(e.target.value))}>
        {[0.75, 1, 1.25, 1.5, 2].map(v => <option key={v} value={v}>{v}×</option>)}
      </select>
    </label>
  );
  const tools = (
    <div className="pc-tools">
      {speed}
      {tool(t.player.subtitles, <Subtitles />, () => p.onPanel("subtitles"), "named", "subtitles")}
      {p.audio && tool(tr ? "Ses" : "Audio", <Headphones />, () => p.onPanel("audio"), "named", "audio")}
      {tool(t.player.servers, <Server />, () => p.onPanel("servers"), "named", "servers")}
    </div>
  );
  const full = tool(p.fullscreen ? t.player.exitFullscreen : t.player.fullscreen,
    p.fullscreen ? <Minimize /> : <Fullscreen />, p.onFullscreen);
  const options = tool(t.settings.playbackOptions, <Settings2 />, () => p.onPanel("playback"), "pc-settings", "playback");
  return (
    <div className="pc" data-layout={layout} data-visible={p.show} inert={!p.show || !!p.panel}>
      <header className="pc-top">
        {tool(t.player.back, <ArrowLeft />, p.onExit, "pc-back")}
        {layout !== "rail" && title}
        <div className="pc-actions">
          {p.onFit && tool(p.cover ? (tr ? "Sığdır" : "Fit") : (tr ? "Doldur" : "Fill"),
            p.cover ? <Maximize /> : <Expand />, p.onFit)}
          {p.mobile && tool(t.player.lockScreen, <Lock />, p.onLock)}
          {layout !== "rail" && options}
        </div>
      </header>
      {layout === "center" && transport}
      {layout === "rail" && <aside className="pc-rail">{options}{tools}</aside>}
      <div className="pc-base">
        {layout === "rail" && title}
        {layout === "dock" && <div className="pc-dock">
          <div className="pc-group">{sound}{next}</div>
          {transport}
          <div className="pc-group">{tools}{full}</div>
        </div>}
        <div className="pc-line">{p.timeline}</div>
        {layout === "center" && <div className="pc-row">
          <div className="pc-group">{sound}{next}</div>
          <div className="pc-group">{tools}{full}</div>
        </div>}
        {layout === "rail" && <div className="pc-row">
          <div className="pc-group">{transport}{next}</div>
          <div className="pc-group">{sound}{full}</div>
        </div>}
      </div>
    </div>
  );
}
