import { describe, it, expect } from 'vitest';
import { compileController } from '../sandbox/compiler';
import { TEMPLATES } from '../sandbox/templates';
import { SimEngine } from './engine';
import { createDefaultConfig, createRigSensors, RunStats, TrackPresetId } from './types';

describe('v2 Controller Sandbox & Multi-Sensor Integration', () => {
  it('rejects scripts missing step()', () => {
    expect(() => compileController('function reset() {}')).toThrow(/step/);
  });

  it('runs Phase 1-7 (5-ToF) and 3-Ultrasonic controllers cleanly across tracks', () => {
    const presets: TrackPresetId[] = ['mixed', 'chained90', 'curves'];
    const phaseResults: { preset: TrackPresetId; stats: RunStats }[] = [];

    const p17 = TEMPLATES.find((t) => t.id === 'phase1to7')!;
    for (const preset of presets) {
      const cfg = createDefaultConfig();
      cfg.trackPreset = preset;
      const engine = new SimEngine(cfg, false);
      const stats = engine.runHeadless(compileController(p17.code), 60);
      console.log(
        `[phase1to7 5-ToF | ${preset.padEnd(9)}] status=${stats.status.padEnd(10)} score=${String(stats.score).padStart(3)} cp=${stats.checkpointsReached}/9 contacts=${stats.wallContacts} time=${(stats.simTimeMs / 1000).toFixed(2)}s minClear=${stats.minClearanceMm.toFixed(1)}mm`
      );
      phaseResults.push({ preset, stats });
    }

    // Verify 3-Ultrasonic template on curves track
    const us3 = TEMPLATES.find((t) => t.id === 'ultrasonic3Wall')!;
    const usCfg = createDefaultConfig();
    usCfg.trackPreset = 'curves';
    usCfg.sensors = createRigSensors('ultrasonic3');
    const usEngine = new SimEngine(usCfg, false);
    const usStats = usEngine.runHeadless(compileController(us3.code), 60);
    console.log(
      `[ultrasonic3Wall | curves   ] status=${usStats.status.padEnd(10)} score=${String(usStats.score).padStart(3)} cp=${usStats.checkpointsReached}/9 contacts=${usStats.wallContacts} time=${(usStats.simTimeMs / 1000).toFixed(2)}s minClear=${usStats.minClearanceMm.toFixed(1)}mm`
    );

    for (const { stats } of phaseResults) {
      expect(stats.status).toBe('FINISHED');
      expect(stats.checkpointsReached).toBe(9);
      expect(stats.wallContacts).toBe(0);
    }
    expect(usStats.status).not.toBe('ERROR');
    expect(usStats.checkpointsReached).toBeGreaterThanOrEqual(4);
  });
});