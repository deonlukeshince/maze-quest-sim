import { describe, it, expect } from 'vitest';
import { compileController } from './compiler';
import { detectPinsFromSketch, preprocessArduinoSource } from './firmware';
import { TEMPLATES } from './templates';
import { SimEngine } from '../sim/engine';
import { createDefaultConfig, createRigSensors } from '../sim/types';

describe('Virtual Firmware Adapter (GPIO, pulseIn, millis, cooperative timers)', () => {
  it('warns loudly on unsupported C++ syntax like classes, pointers, and blocking delay()', () => {
    const res = preprocessArduinoSource(`
      #include <Wire.h>
      class Foo {};
      void setup() { delay(50); }
      void loop() { int* p = 0; }
    `);
    expect(res.isArduinoStyle).toBe(true);
    expect(res.warnings.some((w) => /#include/.test(w))).toBe(true);
    expect(res.warnings.some((w) => /classes/.test(w))).toBe(true);
    expect(res.warnings.some((w) => /pointers/.test(w))).toBe(true);
    expect(res.warnings.some((w) => /delay/.test(w))).toBe(true);
  });

  it('maps GPIO pins to forward/reverse/brake, reads simulated millis() & pulseIn(), and runs cooperative timers', () => {
    const sketch = `
      int ticks = 0;
      unsigned long lastT = 0;
      void setup() {
        pinMode(PIN_ENA, OUTPUT); pinMode(PIN_IN1, OUTPUT); pinMode(PIN_IN2, OUTPUT);
        pinMode(PIN_ENB, OUTPUT); pinMode(PIN_IN3, OUTPUT); pinMode(PIN_IN4, OUTPUT);
        setTimer(() => { ticks++; }, 20);
      }
      void loop() {
        lastT = millis();
        unsigned long us = pulseIn(PIN_ECHO_F, HIGH, 20000);
        if (us < 600) {
          digitalWrite(PIN_IN1, HIGH); digitalWrite(PIN_IN2, HIGH); analogWrite(PIN_ENA, 0);
          digitalWrite(PIN_IN3, HIGH); digitalWrite(PIN_IN4, HIGH); analogWrite(PIN_ENB, 0);
        } else {
          digitalWrite(PIN_IN1, HIGH); digitalWrite(PIN_IN2, LOW); analogWrite(PIN_ENA, 160);
          digitalWrite(PIN_IN3, LOW);  digitalWrite(PIN_IN4, HIGH); analogWrite(PIN_ENB, 120);
        }
        Serial.println("t=" + lastT + " ticks=" + ticks);
      }
    `;

    const ctrl = compileController(sketch);
    expect(ctrl.mode).toBe('arduino');
    ctrl.reset();

    const makeSensorSnap = (distMm: number) => ({
      F: {
        id: 'F', type: 'ultrasonic' as const, distMm, status: 'VALID' as const,
        timestampMs: 0, seq: 1, origin: { x: 0, y: 0 }, worldAngleRad: 0,
        fovDeg: 32, maxRangeMm: 2500, timingBudgetMs: 45, hitPoint: null,
      },
    });
    const baseInfo = {
      simTimeMs: 0, dtMs: 10, batteryV: 8, corridorWidthMm: 250, robotWidthMm: 120,
      frontOverhangMm: 90, wheelAxleXMm: -25, driveType: '2wd' as const, deadbandPwm: 45,
      driverDropV: 1.8, l298DropV: 1.8, frontSensorXMm: 88, sideSensorYMm: 58, sensorIds: ['F'],
    };

    // Far wall -> forward L (+160), reverse R (-120)
    const r1 = ctrl.step(makeSensorSnap(300), { ...baseInfo, simTimeMs: 0 });
    expect(r1.command.pwmL).toBe(160);
    expect(r1.command.pwmR).toBe(-120);
    expect(r1.command.brakeMode).toBe('coast');

    // Close wall (~50mm => ~292us < 600us) at simTimeMs = 25 -> active brake & timer ticked once
    const r2 = ctrl.step(makeSensorSnap(50), { ...baseInfo, simTimeMs: 25 });
    expect(r2.command.pwmL).toBe(0);
    expect(r2.command.brakeMode).toBe('brake');
    expect(r2.logs[0]).toContain('t=25 ticks=1');
  });

  it('runs the built-in Arduino GPIO template through SimEngine cleanly', () => {
    const tpl = TEMPLATES.find((t) => t.id === 'arduinoGpio')!;
    const cfg = createDefaultConfig();
    cfg.trackPreset = 'curves';
    cfg.sensors = createRigSensors('ultrasonic3');
    const engine = new SimEngine(cfg, false);
    const stats = engine.runHeadless(compileController(tpl.code), 40);
    expect(stats.status).not.toBe('ERROR');
    expect(stats.checkpointsReached).toBeGreaterThanOrEqual(4);
  });

  it('transpiles C-style const/mutable arrays, supports delayMicroseconds, and auto-detects Arduino Uno pins', () => {
    const unoSketch = `
      const int trigPins[3] = {8, 10, 12};
      const int echoPins[3] = {9, 7, 13};
      const int safeCm = 20;
      const int enA = 3;
      const int in1 = 2;
      const int in2 = 4;
      const int enB = 11;
      const int in3 = 5;
      const int in4 = 6;
      const int motorSpeed = 150;
      int distCm[3];

      long readCm(int idx) {
        digitalWrite(trigPins[idx], LOW);
        delayMicroseconds(2);
        digitalWrite(trigPins[idx], HIGH);
        delayMicroseconds(10);
        digitalWrite(trigPins[idx], LOW);
        unsigned long us = pulseIn(echoPins[idx], HIGH, 20000);
        return us == 0 ? 400 : (us * 0.0343) * 0.5;
      }

      void setup() {
        Serial.begin(9600);
        for (int i = 0; i < 3; i++) {
          pinMode(trigPins[i], OUTPUT);
          digitalWrite(trigPins[i], LOW);
          pinMode(echoPins[i], INPUT);
        }
        pinMode(enA, OUTPUT); pinMode(in1, OUTPUT); pinMode(in2, OUTPUT);
        pinMode(enB, OUTPUT); pinMode(in3, OUTPUT); pinMode(in4, OUTPUT);
      }

      void loop() {
        for (int i = 0; i < 3; i++) distCm[i] = readCm(i);
        digitalWrite(in1, HIGH); digitalWrite(in2, LOW); analogWrite(enA, motorSpeed);
        digitalWrite(in3, HIGH); digitalWrite(in4, LOW); analogWrite(enB, motorSpeed);
      }
    `;

    const detected = detectPinsFromSketch(unoSketch, ['F', 'L', 'R']);
    expect(detected.pinMap.ENA).toBe(3);
    expect(detected.pinMap.ENB).toBe(11);
    expect(detected.pinMap.sensorEchoPins).toEqual({ 9: 'F', 7: 'L', 13: 'R' });

    const ctrl = compileController(unoSketch, detected.pinMap);
    expect(ctrl.mode).toBe('arduino');
    const cfg = createDefaultConfig();
    cfg.sensors = createRigSensors('ultrasonic3');
    cfg.firmwarePins = detected.pinMap;
    const engine = new SimEngine(cfg, false);
    const stats = engine.runHeadless(ctrl, 0.5);
    expect(stats.status).not.toBe('ERROR');
    expect(engine.dynamics.pose.x).toBeGreaterThan(engine.track.startPose.x + 20);
  });
});