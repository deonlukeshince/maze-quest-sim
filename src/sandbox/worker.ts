/// <reference lib="webworker" />
import { compileController, CompiledController, ControllerInfo } from './compiler';
import { ControlCommand, FirmwarePinMap, SensorReading } from '../sim/types';

type InMsg =
  | { type: 'init'; id: number; code: string; pinMap?: FirmwarePinMap }
  | { type: 'reset'; id: number }
  | { type: 'step'; id: number; sensors: Record<string, SensorReading>; info: ControllerInfo };

type OutMsg =
  | { type: 'ready'; token: string }
  | { type: 'ok'; id: number; token: string; warnings?: string[]; mode?: 'step' | 'arduino' }
  | { type: 'stepResult'; id: number; token: string; command: ControlCommand; logs: string[]; execMs: number }
  | { type: 'error'; id: number; token: string; message: string };

const ctx = self as unknown as DedicatedWorkerGlobalScope;
const send = ctx.postMessage.bind(ctx);
const channelToken =
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `tok_${Date.now()}_${Math.random().toString(36).slice(2)}`;

let controller: CompiledController | null = null;

function lockdownWorkerScope(): void {
  // 1. Disable constructor-chain Function creation (blocks ({}).constructor.constructor('return globalThis')())
  const fnProtos: object[] = [Function.prototype];
  try { fnProtos.push(Object.getPrototypeOf(async function () {})); } catch { /* ignore */ }
  try { fnProtos.push(Object.getPrototypeOf(function* () {})); } catch { /* ignore */ }
  try { fnProtos.push(Object.getPrototypeOf(async function* () {})); } catch { /* ignore */ }

  for (const proto of fnProtos) {
    try {
      Object.defineProperty(proto, 'constructor', {
        value: undefined,
        writable: false,
        configurable: false,
      });
    } catch {
      // ignore if engine disallows
    }
  }

  // 2. Strip network, storage, eval, and postMessage across self and its prototype chain
  const blockedKeys = [
    'postMessage',
    'fetch',
    'XMLHttpRequest',
    'WebSocket',
    'EventSource',
    'importScripts',
    'indexedDB',
    'caches',
    'BroadcastChannel',
    'Worker',
    'SharedWorker',
    'close',
    'eval',
    'Function',
  ];

  let cur: object | null = ctx;
  while (cur && cur !== Object.prototype) {
    for (const key of blockedKeys) {
      if (key in cur) {
        try {
          Object.defineProperty(cur, key, {
            value: undefined,
            writable: false,
            configurable: false,
          });
        } catch {
          // ignore non-configurable host props
        }
      }
    }
    cur = Object.getPrototypeOf(cur);
  }
}

ctx.onmessage = (ev: MessageEvent<InMsg>) => {
  const msg = ev.data;
  try {
    if (msg.type === 'init') {
      controller = null;
      controller = compileController(msg.code, msg.pinMap);
      controller.reset();
      send({
        type: 'ok',
        id: msg.id,
        token: channelToken,
        warnings: controller.warnings,
        mode: controller.mode,
      } satisfies OutMsg);
    } else if (msg.type === 'reset') {
      if (controller) controller.reset();
      send({ type: 'ok', id: msg.id, token: channelToken } satisfies OutMsg);
    } else if (msg.type === 'step') {
      if (!controller) throw new Error('No valid controller loaded. Fix the code and click Apply & Reset.');
      const t0 = performance.now();
      const res = controller.step(msg.sensors, msg.info);
      const execMs = performance.now() - t0;
      send({
        type: 'stepResult',
        id: msg.id,
        token: channelToken,
        command: res.command,
        logs: res.logs,
        execMs,
      } satisfies OutMsg);
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    send({ type: 'error', id: msg.id, token: channelToken, message } satisfies OutMsg);
  }
};

lockdownWorkerScope();
send({ type: 'ready', token: channelToken } satisfies OutMsg);