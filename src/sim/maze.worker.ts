/// <reference lib="webworker" />
import { generateGridMaze } from './gridMaze';
import { GridMazeConfig, TrackData } from './types';

type InMsg = { id: number; cfg: GridMazeConfig; checkpointCount: number };
type OutMsg = { id: number; track: TrackData };

const ctx = self as unknown as DedicatedWorkerGlobalScope;
ctx.onmessage = (ev: MessageEvent<InMsg>) => {
  const track = generateGridMaze(ev.data.cfg, ev.data.checkpointCount);
  ctx.postMessage({ id: ev.data.id, track } satisfies OutMsg);
};