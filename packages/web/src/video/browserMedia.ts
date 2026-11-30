import { PackedVideo, type MediaLibrary, type SceneConfig } from '@xmas/engine';
import type { VideoInfo } from '../api';

/** The converted videos the preview plays, fetched once each and kept in memory. */
const ready = new Map<string, PackedVideo>();
/** What was tried for each video (its upload stamp), so a load or a failure isn't repeated. */
const tried = new Map<string, string>();

export const browserMedia: MediaLibrary & { load(info: VideoInfo): void; loaded(id: string): boolean } = {
  /** A plain lookup: the engine asks every frame until the video is there. */
  video: (id) => ready.get(id),
  loaded: (id) => ready.has(id),
  load(info) {
    if (info.missing) return; // no file on the server to fetch
    if (tried.get(info.id) === info.uploadedAt) return; // loading, loaded, or failed already
    tried.set(info.id, info.uploadedAt);
    const url = `/api/videos/${encodeURIComponent(info.id)}/pack?v=${encodeURIComponent(info.uploadedAt)}`;
    void (async () => {
      try {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const bytes = new Uint8Array(await res.arrayBuffer());
        const video = new PackedVideo({ size: bytes.length, read: (offset, length) => bytes.subarray(offset, offset + length) });
        if (tried.get(info.id) === info.uploadedAt) ready.set(info.id, video); // not if a newer upload has been asked for since
      } catch (e) {
        console.warn(`Video ${info.id} could not be loaded for the preview`, e);
      }
    })();
  },
};

/** Starts loading the videos a scene's video layers play (those in `videos`; a missing one just stays dark). */
export function loadSceneVideos(scene: SceneConfig | null, videos: VideoInfo[]): void {
  for (const l of scene?.layers ?? []) {
    const id = l.effect === 'video' ? l.params?.video : undefined;
    const info = typeof id === 'string' ? videos.find((v) => v.id === id) : undefined;
    if (info) browserMedia.load(info);
  }
}
