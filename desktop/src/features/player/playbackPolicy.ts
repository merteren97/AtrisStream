import type { PlayerSession, StreamSource } from "../../types/models";

export function isHlsStream(stream: StreamSource) {
  return stream.format === "HLS" || /\.m3u8(?:[?#]|$)/i.test(stream.url);
}

// Preserve every fallback, including providers that answered before the preferred one.
export function orderStreams(streams: StreamSource[], quality: string, nativeHls: boolean) {
  let index = -1;
  if (quality !== "Auto") {
    index = streams.findIndex(s => s.quality.toLowerCase().includes(quality.toLowerCase()));
  } else if (nativeHls && streams.length) {
    const first = streams[0];
    index = streams.findIndex(s => s.quality === first.quality &&
      s.audioLang === first.audioLang && isHlsStream(s));
  }
  if (index <= 0) return streams;
  return [streams[index], ...streams.slice(0, index), ...streams.slice(index + 1)];
}

export function createPositionStore(initial: number) {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    read: () => value,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    update(ms: number) {
      if (value === ms) return;
      value = ms;
      listeners.forEach(listener => listener());
    },
  };
}

// Serialize writes within an episode so a late pause can't undo completion.
export function createProgressWriter() {
  let last: { pos: number; dur: number; ended: boolean; done: Promise<void> } | undefined;
  return (pos: number, dur: number, ended: boolean, save: () => Promise<void>) => {
    if (last && ((last.ended && (ended || pos >= last.pos)) ||
        (last.pos === pos && last.dur === dur && last.ended === ended))) return last.done;
    const done: Promise<void> = (last ? last.done.then(save) : save()).catch(() => {
      if (last?.done === done) last = undefined;
    });
    last = { pos, dur, ended, done };
    return done;
  };
}

/** Providers may return duplicate episodes or newest-first results. */
export function nextReleasedEpisode(session: PlayerSession) {
  const { seasonNumber, episodeNumber, episodes } = session;
  if (episodeNumber == null || !episodes?.length) return null;
  const season = seasonNumber ?? episodes.find(e => e.episodeNumber === episodeNumber)?.seasonNumber;
  if (season == null) return null;
  let next: (typeof episodes)[number] | null = null;
  for (const episode of episodes) {
    if (episode.isReleased === false || episode.seasonNumber < season ||
        (episode.seasonNumber === season && episode.episodeNumber <= episodeNumber)) continue;
    if (!next || episode.seasonNumber < next.seasonNumber ||
        (episode.seasonNumber === next.seasonNumber && episode.episodeNumber < next.episodeNumber)) {
      next = episode;
    }
  }
  return next;
}
