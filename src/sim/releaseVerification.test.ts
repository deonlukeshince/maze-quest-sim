import { describe, it, expect } from 'vitest';
import { compileController } from '../sandbox/compiler';
import { DEFAULT_PIN_MAP, detectPinsFromSketch } from '../sandbox/firmware';
import { TEMPLATES } from '../sandbox/templates';
import { SimEngine } from './engine';
import { decodeConfigFromQuery, encodeConfigToQuery, importConfigJson } from './share';
import {
  CONFIG_SCHEMA_VERSION,
  SimConfig,
  createDefaultConfig,
  createRigSensors,
  sanitizeConfig,
} from './types';

function runJsSnippet(code: string, simSec = 1.0, cfgMutator?: (c: SimConfig) => void) {
  const cfg = createDefaultConfig();
  cfg.robot.motorMismatchPct = 0;
  if (cfgMutator) cfgMutator(cfg);
  const engine = new SimEngine(cfg, false);
  const ctrl = compileController(code, cfg.firmwarePins);
  const stats = engine.runHeadless(ctrl, simSec);
  return { engine, stats };
}

describe('Release Verification Suite (MazeSim v5)', () => {
  it('V1: JS code edits (slow, fast, reverse, spin, invalid) visibly change simulation behavior', () => {
    const slow = runJsSnippet('function step(){ return { pwmL: 95, pwmR: 95, debugState: "SLOW" }; }', 1.2);
    const fast = runJsSnippet('function step(){ return { pwmL: 210, pwmR: 210, debugState: "FAST" }; }', 1.2);
    const rev  = runJsSnippet('function step(){ return { pwmL: -130, pwmR: -130, debugState: "REV" }; }', 0.6);
    const spin = runJsSnippet('function step(){ return { pwmL: -130, pwmR: 130, debugState: "SPIN" }; }', 0.8);

    // Fast travels significantly farther than slow
    expect(fast.engine.dynamics.pose.x).toBeGreaterThan(slow.engine.dynamics.pose.x + 80);
    // Reverse moves backward from startX = 165
    expect(rev.engine.dynamics.pose.x).toBeLessThan(155);
    // Differential spin rotates heading CCW while keeping x near start
    expect(spin.engine.dynamics.pose.theta).toBeGreaterThan(0.8);
    expect(Math.abs(spin.engine.dynamics.pose.x - 165)).toBeLessThan(60);
    // Debug state reflects code
    expect(fast.engine.command.debugState).toBe('FAST');
    // Invalid / empty code must throw
    expect(() => compileController('')).toThrow();
    expect(() => compileController('const x = ;')).toThrow();
  });

  it('V2: Arduino sketch edits (motorSpeed & turn direction) reflect accurately via virtual GPIO', () => {
    const makeUnoSketch = (pwmL: number, pwmR: number) => `
      const int trigPins[3] = {8, 10, 12};
      const int echoPins[3] = {9, 7, 13};
      const int enA = 3; const int in1 = 2; const int in2 = 4;
      const int enB = 11; const int in3 = 5; const int in4 = 6;
      void setup() {
        for (int i = 0; i < 3; i++) { pinMode(trigPins[i], OUTPUT); pinMode(echoPins[i], INPUT); }
        pinMode(enA, OUTPUT); pinMode(in1, OUTPUT); pinMode(in2, OUTPUT);
        pinMode(enB, OUTPUT); pinMode(in3, OUTPUT); pinMode(in4, OUTPUT);
      }
      void loop() {
        digitalWrite(in1, ${pwmL >= 0 ? 'HIGH' : 'LOW'});
        digitalWrite(in2, ${pwmL >= 0 ? 'LOW' : 'HIGH'});
        analogWrite(enA, ${Math.abs(pwmL)});
        digitalWrite(in3, ${pwmR >= 0 ? 'HIGH' : 'LOW'});
        digitalWrite(in4, ${pwmR >= 0 ? 'LOW' : 'HIGH'});
        analogWrite(enB, ${Math.abs(pwmR)});
      }
    `;

    const sSlow = makeUnoSketch(110, 110);
    const sFast = makeUnoSketch(220, 220);
    const sTurn = makeUnoSketch(-130, 130);
    const detected = detectPinsFromSketch(sSlow, ['F', 'L', 'R']).pinMap;

    const rSlow = runJsSnippet(sSlow, 1.0, (c) => { c.sensors = createRigSensors('ultrasonic3'); c.firmwarePins = detected; });
    const rFast = runJsSnippet(sFast, 1.0, (c) => { c.sensors = createRigSensors('ultrasonic3'); c.firmwarePins = detected; });
    const rTurn = runJsSnippet(sTurn, 0.7, (c) => { c.sensors = createRigSensors('ultrasonic3'); c.firmwarePins = detected; });

    expect(rFast.engine.dynamics.pose.x).toBeGreaterThan(rSlow.engine.dynamics.pose.x + 80);
    expect(rTurn.engine.dynamics.pose.theta).toBeGreaterThan(0.6);
  });

  it('V3: Real-world physics laws (mass/inertia, battery voltage, driver thermals, friction slip, determinism)', () => {
    const drive = 'function step(){ return { pwmL: 220, pwmR: 220 }; }';

    // 1. Heavier robot accelerates slower over initial 0.25s launch
    const light = runJsSnippet(drive, 0.25, (c) => { c.robot.massKg = 0.22; });
    const heavy = runJsSnippet(drive, 0.25, (c) => { c.robot.massKg = 1.20; });
    expect(light.engine.dynamics.pose.x).toBeGreaterThan(heavy.engine.dynamics.pose.x + 10);

    // 2. Higher battery voltage yields higher speed at identical PWM
    const lowV  = runJsSnippet(drive, 1.0, (c) => { c.robot.batteryStartV = 6.5; });
    const highV = runJsSnippet(drive, 1.0, (c) => { c.robot.batteryStartV = 8.4; });
    expect(highV.engine.dynamics.pose.x).toBeGreaterThan(lowV.engine.dynamics.pose.x + 60);

    // 3. L298N BJT driver heats up more than TB6612 MOSFET under load
    const bjt = runJsSnippet(drive, 1.5, (c) => { c.robot.driverDropV = 1.8; c.robot.deadbandPwm = 45; });
    const fet = runJsSnippet(drive, 1.5, (c) => { c.robot.driverDropV = 0.35; c.robot.deadbandPwm = 24; });
    expect(bjt.engine.dynamics.driverTempC).toBeGreaterThan(fet.engine.dynamics.driverTempC);

    // 4. Deterministic replay with identical seed
    const p17 = TEMPLATES.find((t) => t.id === 'phase1to7')!.code;
    const run1 = runJsSnippet(p17, 6.0, (c) => { c.control.jitterMs = 2; c.control.actuationDelayTicks = 1; });
    const run2 = runJsSnippet(p17, 6.0, (c) => { c.control.jitterMs = 2; c.control.actuationDelayTicks = 1; });
    expect(run1.engine.dynamics.pose.x).toBe(run2.engine.dynamics.pose.x);
    expect(run1.engine.dynamics.pose.y).toBe(run2.engine.dynamics.pose.y);
    expect(run1.engine.dynamics.pose.theta).toBe(run2.engine.dynamics.pose.theta);
  });

  it('V4: 100 hostile randomized configs produce zero NaN or Infinity values', () => {
    const p17 = TEMPLATES.find((t) => t.id === 'phase1to7')!.code;
    const nastyVals = [-9999, -1, 0, NaN, Infinity, -Infinity, 1e9, 0.0001];

    for (let i = 0; i < 100; i++) {
      const pick = (k: number) => nastyVals[(i * 7 + k * 3) % nastyVals.length];
      const raw = {
        version: pick(0),
        corridorWidthMm: pick(1),
        robot: {
          ...createDefaultConfig().robot,
          massKg: pick(2),
          wheelDiameterMm: pick(3),
          wheelbaseMm: pick(4),
          floorFriction: pick(5),
          batteryStartV: pick(6),
          driverDropV: pick(7),
          loadedRpmAt6V: pick(8),
        },
        control: {
          periodMs: pick(9),
          actuationDelayTicks: pick(10),
          jitterMs: pick(11),
          blockingSensorReads: i % 2 === 0,
          tofBlockingMs: pick(12),
          ultrasonicBlockingMs: pick(13),
          irBlockingMs: pick(14),
        },
        rules: {
          checkpointCount: pick(15),
          maxWallContacts: pick(16),
        },
      } as unknown as Partial<SimConfig>;

      const safe = sanitizeConfig(raw);
      const engine = new SimEngine(safe, false);
      engine.runHeadless(compileController(p17, safe.firmwarePins), 0.4);
      const d = engine.dynamics;
      expect(Number.isFinite(d.pose.x)).toBe(true);
      expect(Number.isFinite(d.pose.y)).toBe(true);
      expect(Number.isFinite(d.pose.theta)).toBe(true);
      expect(Number.isFinite(d.vMmS)).toBe(true);
      expect(Number.isFinite(d.omegaRadS)).toBe(true);
      expect(Number.isFinite(d.batteryLoadedV)).toBe(true);
      expect(Number.isFinite(d.driverTempC)).toBe(true);
    }
  });

  it('V5: Real-world sim-to-real stress matrix (prints full scorecard)', () => {
    const p17 = TEMPLATES.find((t) => t.id === 'phase1to7')!.code;
    const us3 = TEMPLATES.find((t) => t.id === 'ultrasonic3Wall')!.code;

    const scenarios: { name: string; code: string; setup: (c: SimConfig) => void }[] = [
      {
        name: '1. Nominal 5-ToF (4 deg laser)',
        code: p17,
        setup: () => {},
      },
      {
        name: '2. Realistic VL53L0X (25 deg cone, 5 rays)',
        code: p17,
        setup: (c) => {
          c.sensors = c.sensors.map((s) => ({ ...s, fovDeg: 25, coneRays: 5 }));
        },
      },
      {
        name: '3. ESP32 Latency (1t delay, ±2ms jitter, I2C block)',
        code: p17,
        setup: (c) => {
          c.control.actuationDelayTicks = 1;
          c.control.jitterMs = 2;
          c.control.blockingSensorReads = true;
        },
      },
      {
        name: '4. Heavy Latency (2t delay, ±3ms jitter, I2C block)',
        code: p17,
        setup: (c) => {
          c.control.actuationDelayTicks = 2;
          c.control.jitterMs = 3;
          c.control.blockingSensorReads = true;
        },
      },
      {
        name: '5. Low Batt 6.8V + FastDrain + 10% Mismatch',
        code: p17,
        setup: (c) => {
          c.robot.batteryStartV = 6.8;
          c.robot.fastDrain = true;
          c.robot.motorMismatchPct = 10;
        },
      },
      {
        name: '6. Slippery Wood (mu=0.45) + 6mm Noise',
        code: p17,
        setup: (c) => {
          c.robot.floorFriction = 0.45;
          c.sensors = c.sensors.map((s) => ({ ...s, noiseMm: 6 }));
        },
      },
      {
        name: '7. 3-US Crosstalk+Multipath (curves, interleaved ON)',
        code: us3,
        setup: (c) => {
          c.trackPreset = 'curves';
          c.sensors = createRigSensors('ultrasonic3');
          c.sensorInterleaved = true;
          c.ultrasonicCrosstalk = true;
          c.ultrasonicMultipath = true;
        },
      },
    ];

    console.log('\n=== REAL-WORLD STRESS MATRIX SCORECARD ===');
    for (const sc of scenarios) {
      const cfg = createDefaultConfig();
      sc.setup(cfg);
      const engine = new SimEngine(cfg, false);
      const stats = engine.runHeadless(compileController(sc.code, cfg.firmwarePins), 75);
      console.log(
        `[${sc.name.padEnd(52)}] status=${stats.status.padEnd(12)} score=${String(stats.score).padStart(3)} cp=${stats.checkpointsReached}/${stats.totalCheckpoints} hits=${stats.wallContacts} t=${(stats.simTimeMs / 1000).toFixed(1)}s minClr=${Number.isFinite(stats.minClearanceMm) ? stats.minClearanceMm.toFixed(1) : '--'}mm`
      );
      expect(stats.status).not.toBe('ERROR');
    }
  });

  it('V6: Release blocker regressions (VER-02 dynamic PIN_ECHO, VER-03 sandbox isolation, VER-04 C zero-init)', () => {
    // VER-04: uninitialized C global `int count;` initializes to 0 -> count++ = 1 -> pwmL = 10
    const uninitSketch = `
      int count;
      bool ready;
      void setup() { pinMode(PIN_ENA, OUTPUT); pinMode(PIN_IN1, OUTPUT); pinMode(PIN_IN2, OUTPUT); }
      void loop() {
        if (!ready) ready = true;
        count++;
        digitalWrite(PIN_IN1, HIGH); digitalWrite(PIN_IN2, LOW);
        analogWrite(PIN_ENA, count * 10);
      }
    `;
    const ctrl4 = compileController(uninitSketch, DEFAULT_PIN_MAP);
    ctrl4.reset();
    const res4 = ctrl4.step({}, {
      simTimeMs: 10, dtMs: 10, batteryV: 8, corridorWidthMm: 250, robotWidthMm: 120,
      frontOverhangMm: 90, wheelAxleXMm: -25, driveType: '2wd', deadbandPwm: 45,
      driverDropV: 1.8, l298DropV: 1.8, frontSensorXMm: 88, sideSensorYMm: 58, sensorIds: [],
    });
    expect(res4.command.pwmL).toBe(10);

    // VER-02: PIN_ECHO_F follows active Uno Pin Map {9: 'F', 7: 'L', 13: 'R'}
    const unoPins = { ...DEFAULT_PIN_MAP, sensorEchoPins: { 9: 'F', 7: 'L', 13: 'R' } };
    const pinSketch = `
      void setup() {}
      void loop() {
        unsigned long us = pulseIn(PIN_ECHO_F, HIGH, 20000);
        Serial.println("us=" + us);
      }
    `;
    const ctrl2 = compileController(pinSketch, unoPins);
    ctrl2.reset();
    const res2 = ctrl2.step(
      {
        F: {
          id: 'F', type: 'ultrasonic', distMm: 200, status: 'VALID', timestampMs: 0, seq: 1,
          origin: { x: 0, y: 0 }, worldAngleRad: 0, fovDeg: 32, maxRangeMm: 2500, timingBudgetMs: 45, hitPoint: null,
        },
      },
      {
        simTimeMs: 10, dtMs: 10, batteryV: 8, corridorWidthMm: 250, robotWidthMm: 120,
        frontOverhangMm: 90, wheelAxleXMm: -25, driveType: '2wd', deadbandPwm: 45,
        driverDropV: 1.8, l298DropV: 1.8, frontSensorXMm: 88, sideSensorYMm: 58, sensorIds: ['F'],
      }
    );
    expect(res2.logs.some((l) => /us=116[0-9]/.test(l))).toBe(true);

    // VER-03: Network, storage, and worker protocol globals are shadowed from user scripts
    const probeSecurity = `
      function step() {
        const leaked = [
          typeof fetch, typeof WebSocket, typeof indexedDB,
          typeof postMessage, typeof self, typeof globalThis, typeof localStorage
        ].filter((t) => t !== 'undefined');
        return { pwmL: leaked.length, pwmR: 0, debugState: leaked.join(',') || 'ISOLATED' };
      }
    `;
    const secCtrl = compileController(probeSecurity, DEFAULT_PIN_MAP);
    secCtrl.reset();
    const secRes = secCtrl.step({}, {
      simTimeMs: 10, dtMs: 10, batteryV: 8, corridorWidthMm: 250, robotWidthMm: 120,
      frontOverhangMm: 90, wheelAxleXMm: -25, driveType: '2wd', deadbandPwm: 45,
      driverDropV: 1.8, l298DropV: 1.8, frontSensorXMm: 88, sideSensorYMm: 58, sensorIds: [],
    });
    expect(secRes.command.pwmL).toBe(0);
    expect(secRes.command.debugState).toBe('ISOLATED');
  });
  it('V7: Deployment checks (v1..v4 schema migration & ?cfg= URL size on 100-wall custom maze)', () => {
    for (const oldVer of [1, 2, 3, 4]) {
      const migrated = importConfigJson(JSON.stringify({ version: oldVer, corridorWidthMm: 260 }));
      expect(migrated.config.version).toBe(CONFIG_SCHEMA_VERSION);
      expect(migrated.config.corridorWidthMm).toBe(260);
      expect(migrated.warning).toMatch(/migrated/);
    }

    const bigCfg = createDefaultConfig();
    bigCfg.mazeMode = 'custom';
    bigCfg.customSegments = Array.from({ length: 100 }, (_, i) => ({
      x1: i * 20, y1: 0, x2: i * 20, y2: 200, reflectivity: 0.92,
    }));
    const query = encodeConfigToQuery(bigCfg);
    const decoded = decodeConfigFromQuery(query);
    console.log(`[DEPLOY ?cfg= URL size] 100-wall custom maze query length = ${query.length} chars`);
    expect(decoded).not.toBeNull();
    expect(decoded!.config.customSegments.length).toBe(100);
  });

  it('V8: Audit regressions (Arduino static locals, int division, comment/string safety, delay, size bounds, import block, high-speed wall)', () => {
    // 1. Dynamic import() rejected at compile time (outside strings/comments), allowed inside strings
    expect(() => compileController('function step(){ import("https://evil.test"); return {pwmL:0,pwmR:0}; }')).toThrow(/Dynamic import/);
    expect(() => compileController('function step(){ const s = "import(ok)"; return {pwmL:0,pwmR:0,debugState:s}; }')).not.toThrow();

    // 2. Oversized source rejected before compile
    expect(() => compileController('function step(){ return {pwmL:0,pwmR:0}; }\n' + 'a'.repeat(70_000))).toThrow(/size limit/);

    // 3. Oversized JSON & ?cfg= rejected before parse/decode
    expect(() => importConfigJson('{"x":"' + 'a'.repeat(140_000) + '"}')).toThrow(/size limit/);
    const bigQuery = decodeConfigFromQuery('?cfg=' + 'A'.repeat(26_000));
    expect(bigQuery?.warning).toMatch(/exceeded 24 KB limit/);

    // 4. Arduino static local persistence, integer division truncation, untouched strings/comments, and Restart reset
    const semanticSketch = `
      // static int fakeInComment = 99;
      void setup() {
        pinMode(PIN_ENA, OUTPUT); pinMode(PIN_IN1, OUTPUT); pinMode(PIN_IN2, OUTPUT);
      }
      void loop() {
        static int calls = 0;
        calls++;
        int cm = 100 / 58; // C integer division = 1 (not 1.724)
        Serial.println("int keep = 1; calls=" + calls + " cm=" + cm);
        digitalWrite(PIN_IN1, HIGH); digitalWrite(PIN_IN2, LOW);
        analogWrite(PIN_ENA, calls * 10 + cm);
      }
    `;
    const ctrl = compileController(semanticSketch, DEFAULT_PIN_MAP);
    const info = {
      simTimeMs: 0, dtMs: 10, batteryV: 8, corridorWidthMm: 250, robotWidthMm: 120,
      frontOverhangMm: 90, wheelAxleXMm: -25, driveType: '2wd' as const, deadbandPwm: 45,
      driverDropV: 1.8, l298DropV: 1.8, frontSensorXMm: 88, sideSensorYMm: 58, sensorIds: [],
    };
    ctrl.reset();
    const t1 = ctrl.step({}, { ...info, simTimeMs: 0 });
    const t2 = ctrl.step({}, { ...info, simTimeMs: 10 });
    expect(t1.command.pwmL).toBe(11); // calls=1, cm=1
    expect(t2.command.pwmL).toBe(21); // static local persisted: calls=2, cm=1
    expect(t1.logs[0]).toBe('int keep = 1; calls=1 cm=1');
    // Restart must reset static locals back to 0
    ctrl.reset();
    const tAfterReset = ctrl.step({}, { ...info, simTimeMs: 0 });
    expect(tAfterReset.command.pwmL).toBe(11);

    // 5. High-speed substepped collision prevents tunneling through a wall
    const cfg = createDefaultConfig();
    cfg.robot.loadedRpmAt6V = 900;
    cfg.robot.batteryStartV = 12.6;
    cfg.robot.motorMismatchPct = 0;
    cfg.rules.maxWallContacts = 0;
    const engine = new SimEngine(cfg, false);
    const fastFwd = compileController('function step(){ return { pwmL: 255, pwmR: 255 }; }', cfg.firmwarePins);
    engine.runHeadless(fastFwd, 2.5);
    // Corridor ends with a perpendicular wall at x = 825mm; robot must NOT tunnel past it
    expect(engine.dynamics.pose.x).toBeLessThan(835);
    expect(engine.stats.wallContacts).toBeGreaterThan(0);
  });

  it('V9: Path A regressions (resumable Arduino delay in loop/helpers, mixed int/float division, multi-scope static)', () => {
    const infoBase = {
      simTimeMs: 0, dtMs: 10, batteryV: 8, corridorWidthMm: 250, robotWidthMm: 120,
      frontOverhangMm: 90, wheelAxleXMm: -25, driveType: '2wd' as const, deadbandPwm: 45,
      driverDropV: 1.8, l298DropV: 1.8, frontSensorXMm: 88, sideSensorYMm: 58, sensorIds: [],
    };

    // 1. R2-02: Mid-loop delay() and helper-function delay() genuinely hold pin state for simulated duration
    const delaySketch = `
      void pulseHigh() {
        digitalWrite(PIN_IN1, HIGH); digitalWrite(PIN_IN2, LOW);
        analogWrite(PIN_ENA, 180);
        delay(500);
      }
      void setup() {
        pinMode(PIN_ENA, OUTPUT); pinMode(PIN_IN1, OUTPUT); pinMode(PIN_IN2, OUTPUT);
      }
      void loop() {
        pulseHigh();
        analogWrite(PIN_ENA, 0);
        delay(500);
      }
    `;
    const dCtrl = compileController(delaySketch, DEFAULT_PIN_MAP);
    dCtrl.reset();
    // t=0..490ms must stay at 180
    expect(dCtrl.step({}, { ...infoBase, simTimeMs: 0 }).command.pwmL).toBe(180);
    expect(dCtrl.step({}, { ...infoBase, simTimeMs: 250 }).command.pwmL).toBe(180);
    expect(dCtrl.step({}, { ...infoBase, simTimeMs: 490 }).command.pwmL).toBe(180);
    // t=500..990ms must drop to 0
    expect(dCtrl.step({}, { ...infoBase, simTimeMs: 500 }).command.pwmL).toBe(0);
    expect(dCtrl.step({}, { ...infoBase, simTimeMs: 990 }).command.pwmL).toBe(0);
    // t=1000ms restarts loop() cleanly back to 180
    expect(dCtrl.step({}, { ...infoBase, simTimeMs: 1000 }).command.pwmL).toBe(180);

    // 2. R2-03: Mixed integer/float division & independent static locals across two functions
    const mathAndStaticSketch = `
      int bumpA() {
        static int c = 0;
        c += 1;
        return c;
      }
      int bumpB() {
        static int c = 10;
        c += 2;
        return c;
      }
      void setup() {}
      void loop() {
        int a = 5;
        int b = 2;
        int mixedInt = 5 / 2 + 0.75; // C: 2 + 0.75 -> 2 (not 3)
        float exactFloat = 5 / 2.0f; // C: 2.5
        float intDivToFloat = a / b; // C: 2
        Serial.println("M=" + mixedInt + ",F=" + exactFloat + ",Q=" + intDivToFloat + ",A=" + bumpA() + ",B=" + bumpB());
      }
    `;
    const mCtrl = compileController(mathAndStaticSketch, DEFAULT_PIN_MAP);
    mCtrl.reset();
    const r1 = mCtrl.step({}, { ...infoBase, simTimeMs: 0 });
    const r2 = mCtrl.step({}, { ...infoBase, simTimeMs: 10 });
    expect(r1.logs[0]).toBe('M=2,F=2.5,Q=2,A=1,B=12');
    expect(r2.logs[0]).toBe('M=2,F=2.5,Q=2,A=2,B=14');
  });
});