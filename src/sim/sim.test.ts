import { describe, it, expect } from 'vitest';
import {
  CONFIG_SCHEMA_VERSION,
  createDefaultConfig,
  createRigSensors,
  makePresetPolygon,
  makeSensor,
  sanitizeConfig,
} from './types';
import { SimEngine } from './engine';
import { generateGridMaze } from './gridMaze';
import { buildTrack, toggleGridWallNear } from './track';
import { SpatialGrid, intersectRaySegment } from './spatialGrid';
import { checkFootprintCollision, createInitialDynamics, getWorldWheels, stepPhysics } from './physics';
import { MultiSensorSuite } from './sensors';
import { decodeConfigFromQuery, encodeConfigToQuery, importConfigJson } from './share';

describe('Schema v3 validation & sharing', () => {
  it('clamps dangerous inputs and migrates older schemas cleanly', () => {
    const cfg = sanitizeConfig({
      corridorWidthMm: -50,
      robot: {
        ...createDefaultConfig().robot,
        wheelbaseMm: 0,
        massKg: -5,
        floorFriction: 99,
        chassisPolygon: makePresetPolygon('hex', 130, 120),
      },
    });
    expect(cfg.version).toBe(CONFIG_SCHEMA_VERSION);
    expect(cfg.robot.wheelbaseMm).toBeGreaterThanOrEqual(40);
    expect(cfg.robot.massKg).toBeGreaterThanOrEqual(0.1);
    expect(cfg.robot.floorFriction).toBeLessThanOrEqual(1.2);
    expect(cfg.corridorWidthMm).toBeGreaterThanOrEqual(180);

    const encoded = encodeConfigToQuery(cfg);
    const decoded = decodeConfigFromQuery(encoded);
    expect(decoded).not.toBeNull();
    expect(decoded!.warning).toBeNull();
    expect(decoded!.config.robot.chassisPolygon.length).toBe(6);

    const migrated = importConfigJson(JSON.stringify({ version: 1, corridorWidthMm: 260 }));
    expect(migrated.warning).toMatch(/migrated/);
    expect(migrated.config.corridorWidthMm).toBe(260);
  });
});

describe('Track, Grid Maze, Undo/Redo & SpatialGrid', () => {
  it('all continuous corridor presets have 9 checkpoints and zero self-intersections', () => {
    const crosses = (a: { x1: number; y1: number; x2: number; y2: number }, b: { x1: number; y1: number; x2: number; y2: number }) => {
      const dx1 = a.x2 - a.x1, dy1 = a.y2 - a.y1;
      const dx2 = b.x2 - b.x1, dy2 = b.y2 - b.y1;
      const denom = dx1 * dy2 - dy1 * dx2;
      if (Math.abs(denom) < 1e-9) return false;
      const rx = b.x1 - a.x1, ry = b.y1 - a.y1;
      const t = (rx * dy2 - ry * dx2) / denom;
      const u = (rx * dy1 - ry * dx1) / denom;
      return t > 0.001 && t < 0.999 && u > 0.001 && u < 0.999;
    };

    for (const preset of ['mixed', 'chained90', 'curves'] as const) {
      const track = buildTrack(preset, 250);
      expect(track.checkpoints.length).toBe(9);
      let hits = 0;
      for (let i = 0; i < track.segments.length; i++) {
        for (let j = i + 1; j < track.segments.length; j++) {
          if (crosses(track.segments[i], track.segments[j])) hits++;
        }
      }
      expect(hits).toBe(0);
    }
  });

  it('supports undo and redo for manual wall editing without corrupting geometry', () => {
    const cfg = createDefaultConfig();
    cfg.mazeMode = 'custom';
    const engine = new SimEngine(cfg, false);
    const initialCount = engine.track.segments.length;

    engine.editAddWall({ x1: 100, y1: 100, x2: 300, y2: 100, reflectivity: 0.92 });
    expect(engine.track.segments.length).toBe(initialCount + 1);
    expect(engine.getSnapshot().canUndo).toBe(true);

    expect(engine.undoEdit()).toBe(true);
    expect(engine.track.segments.length).toBe(initialCount);
    expect(engine.getSnapshot().canRedo).toBe(true);

    expect(engine.redoEdit()).toBe(true);
    expect(engine.track.segments.length).toBe(initialCount + 1);
  });

  it('generates solvable procedural grid mazes and toggles interior walls', () => {
    const gridTrack = generateGridMaze({
      rows: 6, cols: 6, cellWidthMm: 250, cellHeightMm: 250, wallThicknessMm: 10, loopPct: 10, seed: 99,
    });
    expect(gridTrack.centerline.length).toBeGreaterThanOrEqual(11);
    const beforeCount = gridTrack.segments.length;
    const toggled = toggleGridWallNear(gridTrack, 125, 250, 30);
    expect(toggled).not.toBeNull();
    expect(Math.abs(toggled!.segments.length - beforeCount)).toBe(1);
  });

  it('DDA spatial raycast matches brute-force raycast', () => {
    const track = buildTrack('mixed', 250);
    const grid = new SpatialGrid(track.segments, 250);
    for (const ang of [0, 0.4, -0.785, Math.PI / 2, -Math.PI / 2]) {
      const dda = grid.raycast(165, 0, ang, 1200);
      let bruteDist = Infinity;
      for (const seg of track.segments) {
        const hit = intersectRaySegment(165, 0, Math.cos(ang), Math.sin(ang), 1200, seg);
        if (hit && hit.distMm < bruteDist) bruteDist = hit.distMm;
      }
      if (bruteDist === Infinity) expect(dda).toBeNull();
      else expect(dda!.distMm).toBeCloseTo(bruteDist, 4);
    }
  });
});

describe('Real-World Rigid-Body, Motor, Traction, Caster & Wall Collision Physics', () => {
  it('pivots around offset drive axle, stalls inside deadband, and swivels the caster fork', () => {
    const cfg = createDefaultConfig();
    const track = buildTrack('mixed', 250);
    const grid = new SpatialGrid(track.segments, 250);
    const robotCfg = { ...cfg.robot, motorMismatchPct: 0 };

    // Deadband stiction
    const stalled = createInitialDynamics(track.startPose, robotCfg);
    for (let i = 0; i < 60; i++) stepPhysics(stalled, 30, 30, 'coast', robotCfg, grid, 1 / 240);
    expect(stalled.pose.x).toBeCloseTo(track.startPose.x, 3);

    // Offset drive axle pivot + caster swivel
    const dyn = createInitialDynamics(track.startPose, robotCfg);
    const startAxleX = dyn.pose.x + robotCfg.wheelAxleXMm * Math.cos(dyn.pose.theta);
    const startAxleY = dyn.pose.y + robotCfg.wheelAxleXMm * Math.sin(dyn.pose.theta);

    for (let i = 0; i < 50; i++) {
      stepPhysics(dyn, -120, 120, 'coast', robotCfg, grid, 1 / 240);
    }

    const endAxleX = dyn.pose.x + robotCfg.wheelAxleXMm * Math.cos(dyn.pose.theta);
    const endAxleY = dyn.pose.y + robotCfg.wheelAxleXMm * Math.sin(dyn.pose.theta);
    expect(endAxleX).toBeCloseTo(startAxleX, 1);
    expect(endAxleY).toBeCloseTo(startAxleY, 1);
    expect(dyn.pose.theta).toBeGreaterThan(0.1);
    expect(dyn.wheelAngleR).toBeGreaterThan(0.1);
    expect(dyn.wheelAngleL).toBeLessThan(-0.1);
    // Caster fork swivels away from PI toward -PI/2 during CCW spin
    expect(Math.abs(dyn.casterAngleRad - Math.PI)).toBeGreaterThan(0.2);
    expect(dyn.currentA).toBeGreaterThan(0.2);
  });

  it('active electromagnetic braking stops significantly shorter than open-circuit coasting', () => {
    const cfg = createDefaultConfig();
    const track = buildTrack('mixed', 250);
    const grid = new SpatialGrid(track.segments, 250);
    const robotCfg = { ...cfg.robot, motorMismatchPct: 0 };

    const dBrake = createInitialDynamics(track.startPose, robotCfg);
    const dCoast = createInitialDynamics(track.startPose, robotCfg);

    for (let i = 0; i < 90; i++) {
      stepPhysics(dBrake, 200, 200, 'coast', robotCfg, grid, 1 / 240);
      stepPhysics(dCoast, 200, 200, 'coast', robotCfg, grid, 1 / 240);
    }
    const xBefore = dBrake.pose.x;
    for (let i = 0; i < 120; i++) {
      stepPhysics(dBrake, 0, 0, 'brake', robotCfg, grid, 1 / 240);
      stepPhysics(dCoast, 0, 0, 'coast', robotCfg, grid, 1 / 240);
    }

    const stopBrake = dBrake.pose.x - xBefore;
    const stopCoast = dCoast.pose.x - xBefore;
    expect(stopBrake).toBeLessThan(stopCoast * 0.45);
  });

  it('low-friction tile floor induces real tire slip under full-throttle launch', () => {
    const cfg = createDefaultConfig();
    const track = buildTrack('mixed', 250);
    const grid = new SpatialGrid(track.segments, 250);

    const lowGripCfg = { ...cfg.robot, floorFriction: 0.22, motorMismatchPct: 0 };
    const highGripCfg = { ...cfg.robot, floorFriction: 0.98, motorMismatchPct: 0 };

    const low = createInitialDynamics(track.startPose, lowGripCfg);
    const high = createInitialDynamics(track.startPose, highGripCfg);
    let maxLowSlip = 0;

    for (let i = 0; i < 20; i++) {
      stepPhysics(low, 255, 255, 'coast', lowGripCfg, grid, 1 / 240);
      stepPhysics(high, 255, 255, 'coast', highGripCfg, grid, 1 / 240);
      if (low.slipRatio > maxLowSlip) maxLowSlip = low.slipRatio;
    }

    expect(maxLowSlip).toBeGreaterThan(0.2);
    expect(low.pose.x).toBeLessThan(high.pose.x);
  });

  it('angled wall contact slides and deflects without tunneling through the wall', () => {
    const cfg = createDefaultConfig();
    const wallY = 125;
    const grid = new SpatialGrid([{ x1: 0, y1: wallY, x2: 1000, y2: wallY, reflectivity: 0.92 }], 250);
    const robotCfg = { ...cfg.robot, motorMismatchPct: 0 };
    // Start pointing 25 deg into the top wall
    const dyn = createInitialDynamics({ x: 200, y: 40, theta: 0.44 }, robotCfg);

    let hitCount = 0;
    for (let i = 0; i < 160; i++) {
      const col = stepPhysics(dyn, 180, 180, 'coast', robotCfg, grid, 1 / 240);
      if (col.hit) hitCount++;
      // Must NEVER tunnel past the wall at y = 125
      expect(dyn.pose.y).toBeLessThan(wallY);
    }
    expect(hitCount).toBeGreaterThan(0);
    // Slides forward along the wall rather than freezing at impact X
    expect(dyn.pose.x).toBeGreaterThan(260);
    expect(getWorldWheels(dyn.pose, { ...robotCfg, driveType: '4wd' }).length).toBe(4);
  });
});

describe('Multi-Type Sensor Suite (ToF vs Ultrasonic)', () => {
  it('supports arbitrary sensor count, custom IDs, ToF laser, and wide Ultrasonic cones', () => {
    const track = buildTrack('mixed', 250);
    const grid = new SpatialGrid(track.segments, 250);

    const customRig = [
      makeSensor('LASER_F', 'tof', 63, 0, 0),
      makeSensor('SONAR_L', 'ultrasonic', 15, 58, 90),
      makeSensor('SONAR_R', 'ultrasonic', 15, -58, -90),
    ];
    const suite = new MultiSensorSuite(customRig, false, 77);
    suite.update(track.startPose, grid, 0, true);
    const snap = suite.getSnapshot();

    expect(Object.keys(snap)).toEqual(['LASER_F', 'SONAR_L', 'SONAR_R']);
    expect(snap.LASER_F.type).toBe('tof');
    expect(snap.SONAR_L.type).toBe('ultrasonic');
    expect(snap.SONAR_L.status).toBe('VALID');
    expect(createRigSensors('ultrasonic3').every((s) => s.type === 'ultrasonic')).toBe(true);
  });
});
describe('Gap 2, 5, 6 & 8 Verification Tests', () => {
  it('Gap 6: 240s TIMEOUT is distinct from FINISHED and sets finishReason = timeout', () => {
    const cfg = createDefaultConfig();
    const engine = new SimEngine(cfg, false);
    const stalled = {
      mode: 'step' as const,
      warnings: [],
      reset: () => {},
      step: () => ({ command: { pwmL: 0, pwmR: 0, brakeMode: 'coast' as const }, logs: [] }),
    };
    const stats = engine.runHeadless(stalled, 245);
    expect(stats.status).toBe('TIMEOUT');
    expect(stats.finishReason).toBe('timeout');
    expect(stats.simTimeMs).toBeGreaterThanOrEqual(240_000);
  });

  it('Gap 2: actuationDelayTicks delays motor output and seeded jitter stays reproducible', () => {
    const makeRun = (delayTicks: number, jitterMs: number) => {
      const cfg = createDefaultConfig();
      cfg.control.actuationDelayTicks = delayTicks;
      cfg.control.jitterMs = jitterMs;
      cfg.control.blockingSensorReads = jitterMs > 0;
      const engine = new SimEngine(cfg, false);
      const ctrl = {
        mode: 'step' as const,
        warnings: [],
        reset: () => {},
        step: () => ({ command: { pwmL: 180, pwmR: 180, brakeMode: 'coast' as const }, logs: [] }),
      };
      engine.runHeadless(ctrl, 0.25);
      return engine.dynamics.pose.x;
    };

    const xNoDelay = makeRun(0, 0);
    const xDelayed = makeRun(3, 0);
    expect(xDelayed).toBeLessThan(xNoDelay);

    // Same seed with jitter + blocking reads produces bit-for-bit identical results
    const j1 = makeRun(1, 2.0);
    const j2 = makeRun(1, 2.0);
    expect(j1).toBe(j2);
  });

  it('Gap 5: ultrasonic cross-talk occurs when firing together and disappears when interleaved', () => {
    const track = buildTrack('mixed', 250);
    const grid = new SpatialGrid(track.segments, 250);
    const usRig = createRigSensors('ultrasonic3');

    const simultaneous = new MultiSensorSuite(usRig, false, 42, { ultrasonicCrosstalk: true });
    let crosstalkHitsSimul = 0;
    for (let t = 0; t <= 1200; t += 15) {
      simultaneous.update(track.startPose, grid, t);
      const snap = simultaneous.getSnapshot();
      for (const r of Object.values(snap)) {
        if (r.artifact === 'crosstalk') crosstalkHitsSimul++;
      }
    }

    const interleaved = new MultiSensorSuite(usRig, true, 42, { ultrasonicCrosstalk: true });
    let crosstalkHitsInter = 0;
    for (let t = 0; t <= 1200; t += 15) {
      interleaved.update(track.startPose, grid, t);
      const snap = interleaved.getSnapshot();
      for (const r of Object.values(snap)) {
        if (r.artifact === 'crosstalk') crosstalkHitsInter++;
      }
    }

    expect(crosstalkHitsSimul).toBeGreaterThan(0);
    expect(crosstalkHitsInter).toBe(0);
  });

  it('Gap 5: ultrasonic multipath produces occasional longer double-bounce returns in concave corners', () => {
    // 90-degree concave L-corner in front-right of sensor
    const cornerGrid = new SpatialGrid(
      [
        { x1: 200, y1: -200, x2: 200, y2: 200, reflectivity: 0.92 },
        { x1: -200, y1: 120, x2: 200, y2: 120, reflectivity: 0.92 },
      ],
      250
    );
    const angledUs = [makeSensor('US', 'ultrasonic', 0, 0, 35, { fovDeg: 10, coneRays: 1, noiseMm: 0 })];
    const suite = new MultiSensorSuite(angledUs, false, 7, { ultrasonicMultipath: true });

    let multipathCount = 0;
    for (let t = 0; t <= 2000; t += 50) {
      suite.update({ x: 0, y: 0, theta: 0 }, cornerGrid, t);
      if (suite.getSnapshot().US.artifact === 'multipath') multipathCount++;
    }
    expect(multipathCount).toBeGreaterThan(0);
  });

  it('Gap 8: steady circular turn satisfies analytic centripetal relation and applies +omega*vLat coupling', () => {
    const cfg = createDefaultConfig();
    const emptyGrid = new SpatialGrid([], 250);
    const hiGrip = { ...cfg.robot, floorFriction: 1.0, motorMismatchPct: 0, casterDrag: 0 };
    const dyn = createInitialDynamics({ x: 0, y: 0, theta: 0 }, hiGrip);

    for (let i = 0; i < 600; i++) {
      stepPhysics(dyn, 130, 175, 'coast', hiGrip, emptyGrid, 1 / 240);
    }
    const v = dyn.vMmS / 1000;
    const omega = dyn.omegaRadS;
    expect(v).toBeGreaterThan(0.15);
    expect(omega).toBeGreaterThan(0.3);
    // Centripetal acceleration v * omega stays below tire lateral grip mu * g -> zero lateral slip
    expect(Math.abs(v * omega)).toBeLessThan(hiGrip.floorFriction * 9.81);
    expect(Math.abs(dyn.vLatMmS)).toBeLessThan(2);

    // Direct check of +omega * vLat body-frame coupling when drifting sideways while rotating
    const driftDyn = createInitialDynamics({ x: 0, y: 0, theta: 0 }, hiGrip);
    driftDyn.vMmS = 300;
    driftDyn.vLatMmS = -200; // sliding right (-y) while turning CCW (+omega)
    driftDyn.omegaRadS = 3.0;
    stepPhysics(driftDyn, 0, 0, 'coast', { ...hiGrip, floorFriction: 0.15 }, emptyGrid, 1 / 240);
    // Coupling term omega * vLat = 3.0 * (-0.2) = -0.6 m/s^2 slows vMmS more than rolling drag alone
    expect(driftDyn.vMmS).toBeLessThan(298);
  });
});