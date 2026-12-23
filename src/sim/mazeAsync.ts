import { generateGridMaze } from './gridMaze';
import { GridMazeConfig, TrackData } from './types';

let worker: Worker | null = null;
let reqId = 0;
const pending = new Map<number, (t: TrackData) => void>();

export function generateGridMazeAsync(cfg: GridMazeConfig, checkpointCount = 9): Promise<TrackData> {
  if (typeof Worker === 'undefined') {
    return Promise.resolve(generateGridMaze(cfg, checkpointCount));
  }
  if (!worker) {
    worker = new Worker(new URL('./maze.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (ev: MessageEvent<{ id: number; track: TrackData }>) => {
      const resolve = pending.get(ev.data.id);
      if (resolve) {
        pending.delete(ev.data.id);
        resolve(ev.data.track);
      }
    };
  }
  const id = ++reqId;
  return new Promise((resolve) => {
    pending.set(id, resolve);
    worker!.postMessage({ id, cfg, checkpointCount });
  });
}