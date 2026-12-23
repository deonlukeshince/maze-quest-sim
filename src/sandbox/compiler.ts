import { ControlCommand, FirmwarePinMap, SensorReading } from '../sim/types';
import { createFirmwareRuntime, maskCommentsAndStrings, preprocessArduinoSource } from './firmware';

// Capture Function constructor privately before worker.ts locks down Function.prototype.constructor
const SafeFunction = Function;

export const MAX_CONTROLLER_CODE_CHARS = 65_536;
const MAX_LOGS_PER_STEP = 20;
const MAX_LOG_LINE_CHARS = 240;
const MAX_DEBUG_METRICS = 12;

export interface ControllerInfo {
  simTimeMs: number;
  dtMs: number;
  batteryV: number;
  corridorWidthMm: number;
  robotWidthMm: number;
  frontOverhangMm: number;
  wheelAxleXMm: number;
  driveType: '2wd' | '4wd';
  deadbandPwm: number;
  driverDropV: number;
  l298DropV: number;
  frontSensorXMm: number;
  sideSensorYMm: number;
  sensorIds: string[];
}

export interface CompiledController {
  mode: 'step' | 'arduino';
  warnings: string[];
  reset: () => void;
  step: (
    sensors: Record<string, SensorReading>,
    info: ControllerInfo
  ) => { command: ControlCommand; logs: string[] };
}

function sanitizeMetrics(raw: unknown): Record<string, number | string> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out: Record<string, number | string> = {};
  let count = 0;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (count >= MAX_DEBUG_METRICS) break;
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    if (typeof v === 'number' && Number.isFinite(v)) {
      out[k.slice(0, 24)] = v;
      count++;
    } else if (typeof v === 'string') {
      out[k.slice(0, 24)] = v.slice(0, 48);
      count++;
    }
  }
  return count > 0 ? out : undefined;
}

export function compileController(code: string, pinMap?: FirmwarePinMap): CompiledController {
  if (typeof code !== 'string') {
    throw new Error('Controller source must be a string.');
  }
  if (code.length > MAX_CONTROLLER_CODE_CHARS) {
    throw new Error(`Controller source exceeds ${Math.round(MAX_CONTROLLER_CODE_CHARS / 1024)} KB size limit.`);
  }

  // Reject dynamic import() and direct eval() outside comments/strings before compiling
  const { masked } = maskCommentsAndStrings(code);
  if (/\bimport\s*\(/.test(masked)) {
    throw new Error('Dynamic import() is not permitted in controller code.');
  }
  if (/\beval\s*\(/.test(masked)) {
    throw new Error('Direct eval() is not permitted in controller code.');
  }

  const logs: string[] = [];
  const pushLog = (msg: string) => {
    if (logs.length < MAX_LOGS_PER_STEP) {
      logs.push(String(msg).slice(0, MAX_LOG_LINE_CHARS));
    }
  };

  const sandboxConsole = {
    log: (...args: unknown[]) =>
      pushLog(args.map((a) => (typeof a === 'object' ? JSON.stringify(a) : String(a))).join(' ')),
    warn: (...args: unknown[]) => pushLog('[WARN] ' + args.map(String).join(' ')),
    error: (...args: unknown[]) => pushLog('[ERR] ' + args.map(String).join(' ')),
  };

  const pre = preprocessArduinoSource(code);
  const fw = createFirmwareRuntime(pushLog, pinMap);

  const BLOCKED_SANDBOX_GLOBALS = [
    'self', 'globalThis', 'window', 'document', 'fetch', 'XMLHttpRequest',
    'WebSocket', 'EventSource', 'importScripts', 'indexedDB', 'caches',
    'localStorage', 'sessionStorage', 'navigator', 'postMessage', 'close',
    'Worker', 'SharedWorker', 'BroadcastChannel', 'location', 'Function',
  ];
  const envKeys = Object.keys(fw.env);
  const envVals = envKeys.map((k) => fw.env[k]);
  const blockedVals = BLOCKED_SANDBOX_GLOBALS.map(() => undefined);

  const wrapped = `
    "use strict";
    ${pre.code}
    return {
      reset: typeof reset === 'function' ? reset : null,
      step: typeof step === 'function' ? step : null,
      setup: typeof setup === 'function' ? setup : null,
      loop: typeof loop === 'function' ? loop : null
    };
  `;

  const factory = new SafeFunction('console', ...BLOCKED_SANDBOX_GLOBALS, ...envKeys, wrapped) as (
    c: typeof sandboxConsole,
    ...rest: unknown[]
  ) => {
    reset: (() => void) | null;
    step: ((s: Record<string, SensorReading>, i: ControllerInfo) => ControlCommand) | null;
    setup: (() => void) | null;
    loop: (() => unknown) | null;
  };

  const createInstance = () => factory(sandboxConsole, ...blockedVals, ...envVals);
  let instance = createInstance();

  if (typeof instance.step === 'function') {
    return {
      mode: 'step',
      warnings: pre.warnings,
      reset: () => {
        logs.length = 0;
        fw.reset();
        if (instance.reset) instance.reset();
      },
      step: (sensors, info) => {
        logs.length = 0;
        fw.beginTick(sensors, info.simTimeMs);
        fw.runCooperativeTimers(info.simTimeMs);
        const raw = instance.step!(sensors, info) || { pwmL: 0, pwmR: 0 };
        const pwmL = Number.isFinite(raw.pwmL) ? Math.max(-255, Math.min(255, raw.pwmL)) : 0;
        const pwmR = Number.isFinite(raw.pwmR) ? Math.max(-255, Math.min(255, raw.pwmR)) : 0;
        return {
          command: {
            pwmL,
            pwmR,
            brakeMode: raw.brakeMode === 'brake' ? 'brake' : 'coast',
            debugState: typeof raw.debugState === 'string' ? raw.debugState.slice(0, 40) : undefined,
            debugMetrics: sanitizeMetrics(raw.debugMetrics),
          },
          logs: logs.slice(),
        };
      },
    };
  }

  if (typeof instance.loop === 'function') {
    let setupRan = false;
    let loopGen: Generator<unknown, unknown, unknown> | null = null;
    let resumeAtMs = 0;

    const startFreshLoop = (simTimeMs: number) => {
      const ret = instance.loop!();
      if (ret && typeof (ret as Generator).next === 'function') {
        const gen = ret as Generator<unknown, unknown, unknown>;
        const firstRes = gen.next();
        if (firstRes.done) {
          loopGen = null;
        } else {
          loopGen = gen;
          if (typeof firstRes.value === 'number' && firstRes.value > 0) {
            resumeAtMs = simTimeMs + Math.min(5000, firstRes.value);
          }
        }
      }
    };

    return {
      mode: 'arduino',
      warnings: pre.warnings,
      reset: () => {
        logs.length = 0;
        fw.reset();
        setupRan = false;
        loopGen = null;
        resumeAtMs = 0;
        instance = createInstance();
        if (instance.reset) instance.reset();
      },
      step: (sensors, info) => {
        logs.length = 0;
        fw.beginTick(sensors, info.simTimeMs);
        if (!setupRan) {
          setupRan = true;
          if (instance.setup) instance.setup();
        }
        fw.runCooperativeTimers(info.simTimeMs);

        if (info.simTimeMs + 1e-6 >= resumeAtMs) {
          if (loopGen) {
            const nextRes = loopGen.next();
            if (nextRes.done) {
              loopGen = null;
              startFreshLoop(info.simTimeMs);
            } else if (typeof nextRes.value === 'number' && nextRes.value > 0) {
              resumeAtMs = info.simTimeMs + Math.min(5000, nextRes.value);
            }
          } else {
            startFreshLoop(info.simTimeMs);
          }
        }

        const cmd = fw.readMotorCommand();
        return { command: cmd, logs: logs.slice() };
      },
    };
  }

  throw new Error('Controller must define either function step(sensors, info) or Arduino setup()/loop().');
}