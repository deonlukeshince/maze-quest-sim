import { RunStats, SimConfig } from './types';

const STORAGE_KEY = 'mazesim_v5_run_history';
const MAX_SAVED_RUNS = 100;

export interface SavedRunRecord {
  id: string;
  label: string;
  recordedAtIso: string;
  recordedAtClock: string;
  simTimeMs: number;
  wallTimeMs: number;
  speedMult: number;
  status: RunStats['status'];
  score: number;
  checkpointsReached: number;
  totalCheckpoints: number;
  wallContacts: number;
  maxWallContacts: number;
  minClearanceMm: number;
  trackSummary: string;
  designSummary: string;
}

export interface RunComparison {
  simDeltaMs: number;
  wallDeltaMs: number;
  scoreDelta: number;
  clearanceDeltaMm: number;
}

function getStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function buildRunRecord(
  stats: RunStats,
  config: SimConfig,
  templateName: string,
  speedMult: number,
  label: string,
  now = new Date()
): SavedRunRecord {
  const trackSummary =
    config.mazeMode === 'corridor'
      ? `Corridor:${config.trackPreset}`
      : config.mazeMode === 'grid'
      ? `Grid:${config.gridMaze.rows}x${config.gridMaze.cols}`
      : 'Custom';

  const designSummary = `${config.robot.driveType.toUpperCase()} · ${config.robot.loadedRpmAt6V}RPM · ${config.robot.driverPreset.toUpperCase()} · ${config.sensors.length}S · ${templateName}`;
  const cleanLabel = label.trim().slice(0, 60) || `${trackSummary} (${templateName})`;

  return {
    id: `run_${now.getTime()}_${Math.floor(Math.random() * 10000)}`,
    label: cleanLabel,
    recordedAtIso: now.toISOString(),
    recordedAtClock: now.toLocaleTimeString(),
    simTimeMs: Math.round(stats.simTimeMs),
    wallTimeMs: Math.round(stats.wallTimeMs),
    speedMult,
    status: stats.status,
    score: stats.score,
    checkpointsReached: stats.checkpointsReached,
    totalCheckpoints: stats.totalCheckpoints,
    wallContacts: stats.wallContacts,
    maxWallContacts: stats.maxWallContacts,
    minClearanceMm: Number.isFinite(stats.minClearanceMm) ? Number(stats.minClearanceMm.toFixed(1)) : -1,
    trackSummary,
    designSummary,
  };
}

export function listSavedRuns(): SavedRunRecord[] {
  const ls = getStorage();
  if (!ls) return [];
  try {
    const raw = ls.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveRunRecord(record: SavedRunRecord): SavedRunRecord[] {
  const next = [record, ...listSavedRuns()].slice(0, MAX_SAVED_RUNS);
  const ls = getStorage();
  if (ls) {
    try {
      ls.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore quota errors
    }
  }
  return next;
}

export function deleteSavedRun(id: string): SavedRunRecord[] {
  const next = listSavedRuns().filter((r) => r.id !== id);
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

export function clearSavedRuns(): SavedRunRecord[] {
  const ls = getStorage();
  if (ls) {
    try {
      ls.removeItem(STORAGE_KEY);
    } catch {
      // Ignore storage errors
    }
  }
  return [];
}

export function findFastestFinishedRun(runs: SavedRunRecord[]): SavedRunRecord | null {
  let best: SavedRunRecord | null = null;
  for (const r of runs) {
    if (r.status !== 'FINISHED') continue;
    if (!best || r.simTimeMs < best.simTimeMs) best = r;
  }
  return best;
}

export function compareRunToBaseline(run: SavedRunRecord, baseline: SavedRunRecord): RunComparison {
  return {
    simDeltaMs: run.simTimeMs - baseline.simTimeMs,
    wallDeltaMs: run.wallTimeMs - baseline.wallTimeMs,
    scoreDelta: run.score - baseline.score,
    clearanceDeltaMm:
      run.minClearanceMm >= 0 && baseline.minClearanceMm >= 0
        ? Number((run.minClearanceMm - baseline.minClearanceMm).toFixed(1))
        : 0,
  };
}

export function exportRunsCsv(runs: SavedRunRecord[]): string {
  const header = [
    'clockTime',
    'label',
    'status',
    'simTimeSec',
    'wallTimeSec',
    'speedMult',
    'score',
    'checkpointsReached',
    'totalCheckpoints',
    'wallContacts',
    'maxWallContacts',
    'minClearanceMm',
    'track',
    'design',
  ].join(',');

  const esc = (v: string) => `"${String(v).replace(/"/g, '""')}"`;
  const rows = runs.map((r) =>
    [
      esc(r.recordedAtClock),
      esc(r.label),
      r.status,
      (r.simTimeMs / 1000).toFixed(2),
      (r.wallTimeMs / 1000).toFixed(2),
      r.speedMult,
      r.score,
      r.checkpointsReached,
      r.totalCheckpoints,
      r.wallContacts,
      r.maxWallContacts,
      r.minClearanceMm,
      esc(r.trackSummary),
      esc(r.designSummary),
    ].join(',')
  );
  return [header, ...rows].join('\n');
}