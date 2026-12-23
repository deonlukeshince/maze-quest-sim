import { describe, it, expect } from 'vitest';
import { SimEngine } from './engine';
import { buildRunRecord, compareRunToBaseline, exportRunsCsv, findFastestFinishedRun } from './runHistory';
import { createDefaultConfig } from './types';

describe('Configurable Checkpoints & Disqualification Rules', () => {
  it('supports custom checkpoint counts, interactive add/move/delete, and Undo/Redo', () => {
    const cfg = createDefaultConfig();
    cfg.rules.checkpointCount = 4;
    const engine = new SimEngine(cfg, false);
    expect(engine.track.checkpoints.length).toBe(4);

    engine.editAddCheckpoint(500, 300, 90);
    expect(engine.track.checkpoints.length).toBe(5);
    expect(engine.track.checkpoints[4]).toMatchObject({ id: 5, x: 500, y: 300, radiusMm: 90 });

    engine.beginBatchEdit();
    engine.editMoveCheckpoint(5, 650, 325, false);
    expect(engine.track.checkpoints[4]).toMatchObject({ x: 650, y: 325 });

    engine.editRemoveCheckpoint(2);
    expect(engine.track.checkpoints.length).toBe(4);
    expect(engine.track.checkpoints.map((c) => c.id)).toEqual([1, 2, 3, 4]);

    // Undo deletion restores 5 checkpoints
    expect(engine.undoEdit()).toBe(true);
    expect(engine.track.checkpoints.length).toBe(5);
  });

  it('respects custom disqualification contact limit and 0 = unlimited', () => {
    // Drive straight into the wall on purpose to trigger repeated contacts
    const wallRammer = {
      mode: 'step' as const,
      warnings: [],
      reset: () => {},
      step: () => ({ command: { pwmL: 180, pwmR: 120, brakeMode: 'coast' as const }, logs: [] }),
    };

    const strictCfg = createDefaultConfig();
    strictCfg.rules.maxWallContacts = 2;
    const strictEng = new SimEngine(strictCfg, false);
    const strictStats = strictEng.runHeadless(wallRammer, 10);
    expect(strictStats.wallContacts).toBe(2);
    expect(strictStats.status).toBe('DISQUALIFIED');
    expect(strictStats.finishReason).toBe('disqualified');

    const noDqCfg = createDefaultConfig();
    noDqCfg.rules.maxWallContacts = 0;
    const noDqEng = new SimEngine(noDqCfg, false);
    const noDqStats = noDqEng.runHeadless(wallRammer, 5);
    expect(noDqStats.wallContacts).toBeGreaterThanOrEqual(3);
    expect(noDqStats.status).not.toBe('DISQUALIFIED');
  });
});

describe('Multi-Run Time Recorder & Iteration Comparison', () => {
  it('records sim/wall times, finds fastest finished run, computes deltas, and exports CSV', () => {
    const cfg = createDefaultConfig();
    const baseStats = {
      simTimeMs: 32000,
      wallTimeMs: 16000,
      checkpointsReached: 9,
      totalCheckpoints: 9,
      wallContacts: 0,
      maxWallContacts: 6,
      score: 180,
      status: 'FINISHED' as const,
      finishReason: 'finished' as const,
      minClearanceMm: 22.5,
      errorMessage: null,
    };

    const runA = buildRunRecord(baseStats, cfg, 'phase1to7', 2, 'Baseline 220RPM');
    const runB = buildRunRecord(
      { ...baseStats, simTimeMs: 27500, wallTimeMs: 13750, minClearanceMm: 19.0 },
      cfg,
      'phase1to7',
      2,
      'Faster 300RPM'
    );
    const runC = buildRunRecord(
      { ...baseStats, simTimeMs: 12000, status: 'DISQUALIFIED', finishReason: 'disqualified', score: 20 },
      cfg,
      'phase1to7',
      2,
      'Failed DQ'
    );

    const fastest = findFastestFinishedRun([runA, runB, runC]);
    expect(fastest?.id).toBe(runB.id);

    const delta = compareRunToBaseline(runB, runA);
    expect(delta.simDeltaMs).toBe(-4500);
    expect(delta.wallDeltaMs).toBe(-2250);
    expect(delta.clearanceDeltaMm).toBe(-3.5);

    const csv = exportRunsCsv([runB, runA]);
    expect(csv).toContain('simTimeSec,wallTimeSec');
    expect(csv).toContain('Faster 300RPM');
    expect(csv).toContain('27.50,13.75');
  });
});