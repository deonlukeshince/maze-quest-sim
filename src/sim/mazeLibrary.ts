import { computeBounds } from './track';
import { TrackData } from './types';

const STORAGE_KEY = 'mazesim_v3_saved_mazes';

export interface SavedMazeEntry {
  id: string;
  name: string;
  savedAt: string;
  track: TrackData;
}

export function cloneTrackData(t: TrackData): TrackData {
  return {
    ...t,
    segments: t.segments.map((s) => ({ ...s })),
    centerline: t.centerline.map((p) => ({ ...p })),
    checkpoints: t.checkpoints.map((c) => ({ ...c })),
    startPose: { ...t.startPose },
    finishPos: { ...t.finishPos },
    bounds: { ...t.bounds },
    gridMeta: t.gridMeta
      ? {
          ...t.gridMeta,
          hWalls: t.gridMeta.hWalls.map((r) => r.slice()),
          vWalls: t.gridMeta.vWalls.map((r) => r.slice()),
        }
      : undefined,
  };
}

function getStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function listSavedMazes(): SavedMazeEntry[] {
  const ls = getStorage();
  if (!ls) return [];
  try {
    const raw = ls.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item) => item && typeof item.id === 'string' && typeof item.name === 'string' && item.track)
      .map((item) => ({
        id: item.id,
        name: item.name,
        savedAt: typeof item.savedAt === 'string' ? item.savedAt : '',
        track: {
          ...item.track,
          bounds: computeBounds(item.track.segments ?? [], [item.track.startPose, item.track.finishPos].filter(Boolean)),
        } as TrackData,
      }));
  } catch {
    return [];
  }
}

export function saveMazeToLibrary(name: string, track: TrackData): SavedMazeEntry[] {
  const cleanName = name.trim().slice(0, 48) || `Maze ${new Date().toLocaleTimeString()}`;
  const existing = listSavedMazes();
  const cloned = cloneTrackData(track);
  const idx = existing.findIndex((e) => e.name.toLowerCase() === cleanName.toLowerCase());

  const entry: SavedMazeEntry = {
    id: idx >= 0 ? existing[idx].id : `maze_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
    name: cleanName,
    savedAt: new Date().toLocaleString(),
    track: cloned,
  };

  const next = idx >= 0 ? existing.map((e, i) => (i === idx ? entry : e)) : [entry, ...existing].slice(0, 25);
  const ls = getStorage();
  if (ls) {
    try {
      ls.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage quota errors
    }
  }
  return next;
}

export function deleteSavedMaze(id: string): SavedMazeEntry[] {
  const next = listSavedMazes().filter((e) => e.id !== id);
  const ls = getStorage();
  if (ls) {
    try {
      ls.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage errors
    }
  }
  return next;
}