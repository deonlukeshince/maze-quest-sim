import { ControllerInfo, MAX_CONTROLLER_CODE_CHARS } from './compiler';
import { ControlCommand, FirmwarePinMap, SensorReading } from '../sim/types';

export interface WorkerLike {
  onmessage: ((this: any, ev: MessageEvent) => any) | null;
  onerror: ((this: any, ev: any) => any) | null;
  postMessage(message: unknown): void;
  terminate(): void;
}

export interface RunnerOptions {
  workerFactory?: () => WorkerLike;
  startupTimeoutMs?: number;
  initTimeoutMs?: number;
  resetTimeoutMs?: number;
  stepBudgetMs?: number;
  backstopMultiplier?: number;
  maxConsecutiveSlow?: number;
}

interface PendingReq {
  resolve: (val: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

function validateCommandPayload(raw: unknown): ControlCommand {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Malformed worker command payload.');
  }
  const c = raw as Record<string, unknown>;
  const pwmL = typeof c.pwmL === 'number' && Number.isFinite(c.pwmL) ? Math.max(-255, Math.min(255, c.pwmL)) : 0;
  const pwmR = typeof c.pwmR === 'number' && Number.isFinite(c.pwmR) ? Math.max(-255, Math.min(255, c.pwmR)) : 0;
  const brakeMode = c.brakeMode === 'brake' ? 'brake' : 'coast';
  const debugState = typeof c.debugState === 'string' ? c.debugState.slice(0, 40) : undefined;
  const delayMs =
    typeof c.delayMs === 'number' && Number.isFinite(c.delayMs) && c.delayMs > 0
      ? Math.min(5000, c.delayMs)
      : undefined;
  const debugMetrics =
    c.debugMetrics && typeof c.debugMetrics === 'object' && !Array.isArray(c.debugMetrics)
      ? (c.debugMetrics as Record<string, number | string>)
      : undefined;
  return { pwmL, pwmR, brakeMode, debugState, debugMetrics, delayMs };
}

export class SandboxRunner {
  private worker: WorkerLike | null = null;
  private readyPromise: Promise<void> | null = null;
  private resolveReady: (() => void) | null = null;
  private rejectReady: ((err: Error) => void) | null = null;
  private startupTimer: ReturnType<typeof setTimeout> | null = null;
  private channelToken: string | null = null;

  private reqId = 0;
  private pending = new Map<number, PendingReq>();
  private lastCode = '';
  private lastPinMap: FirmwarePinMap | undefined = undefined;
  private hasValidCode = false;
  private slowStreak = 0;

  private readonly workerFactory: () => WorkerLike;
  private readonly startupTimeoutMs: number;
  private readonly initTimeoutMs: number;
  private readonly resetTimeoutMs: number;
  private readonly stepBudgetMs: number;
  private readonly backstopMultiplier: number;
  private readonly maxConsecutiveSlow: number;

  constructor(opts: RunnerOptions = {}) {
    this.workerFactory =
      opts.workerFactory ??
      (() => new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' }));
    this.startupTimeoutMs = opts.startupTimeoutMs ?? 5000;
    this.initTimeoutMs = opts.initTimeoutMs ?? 2000;
    this.resetTimeoutMs = opts.resetTimeoutMs ?? 500;
    this.stepBudgetMs = opts.stepBudgetMs ?? 60;
    this.backstopMultiplier = opts.backstopMultiplier ?? 5;
    this.maxConsecutiveSlow = opts.maxConsecutiveSlow ?? 2;
  }

  private ensureWorkerReady(): Promise<WorkerLike> {
    if (!this.worker) {
      const w = this.workerFactory();
      this.worker = w;
      this.channelToken = null;
      this.slowStreak = 0;

      this.readyPromise = new Promise<void>((resolve, reject) => {
        this.resolveReady = resolve;
        this.rejectReady = reject;
        this.startupTimer = setTimeout(() => {
          const err = new Error(`Worker failed to start within ${this.startupTimeoutMs}ms.`);
          this.recycleWorker();
          reject(err);
        }, this.startupTimeoutMs);
      });

      w.onmessage = (ev: MessageEvent) => {
        const msg = ev.data;
        if (!msg || typeof msg !== 'object') return;

        if (msg.type === 'ready' && this.resolveReady) {
          this.channelToken = typeof msg.token === 'string' && msg.token.length > 0 ? msg.token : null;
          if (this.startupTimer) {
            clearTimeout(this.startupTimer);
            this.startupTimer = null;
          }
          this.resolveReady();
          this.resolveReady = null;
          this.rejectReady = null;
          return;
        }

        // Enforce unforgeable channel token to reject spoofed worker protocol messages
        if (this.channelToken !== null && msg.token !== this.channelToken) {
          const err = new Error('Sandbox security violation: rejected unauthenticated worker message.');
          this.failAll(err);
          this.recycleWorker();
          return;
        }

        const p = this.pending.get(msg.id);
        if (!p) return;
        clearTimeout(p.timer);
        this.pending.delete(msg.id);
        if (msg.type === 'error') {
          p.reject(new Error(typeof msg.message === 'string' ? msg.message : 'Worker error'));
        } else {
          p.resolve(msg);
        }
      };

      w.onerror = (ev: { message?: string }) => {
        const err = new Error(`Worker crashed: ${ev?.message || 'unexpected runtime error'}`);
        if (this.rejectReady) {
          this.rejectReady(err);
          this.resolveReady = null;
          this.rejectReady = null;
        }
        this.failAll(err);
        this.recycleWorker();
      };
    }

    const wRef = this.worker;
    return (this.readyPromise ?? Promise.resolve()).then(() => {
      if (!this.worker || this.worker !== wRef) {
        throw new Error('Worker terminated before becoming ready.');
      }
      return wRef;
    });
  }

  private failAll(err: Error): void {
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(err);
    }
    this.pending.clear();
  }

  private recycleWorker(): void {
    if (this.startupTimer) {
      clearTimeout(this.startupTimer);
      this.startupTimer = null;
    }
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    this.channelToken = null;
    this.readyPromise = null;
    this.resolveReady = null;
    this.rejectReady = null;
    this.slowStreak = 0;
  }

  private async call(
    payload: Record<string, unknown>,
    hardTimeoutMs: number,
    timeoutLabel: string
  ): Promise<unknown> {
    const w = await this.ensureWorkerReady();
    const id = ++this.reqId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        this.recycleWorker();
        reject(new Error(timeoutLabel));
      }, hardTimeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      w.postMessage({ ...payload, id });
    });
  }

  async loadCode(code: string, pinMap?: FirmwarePinMap): Promise<{ warnings: string[]; mode: 'step' | 'arduino' }> {
    this.lastCode = code;
    this.lastPinMap = pinMap;
    this.hasValidCode = false;
    this.slowStreak = 0;
    if (code.length > MAX_CONTROLLER_CODE_CHARS) {
      throw new Error(`Controller source exceeds ${Math.round(MAX_CONTROLLER_CODE_CHARS / 1024)} KB size limit.`);
    }
    const res = (await this.call(
      { type: 'init', code, pinMap },
      this.initTimeoutMs,
      `Controller init never returned (>${this.initTimeoutMs}ms).`
    )) as { warnings?: string[]; mode?: 'step' | 'arduino' };
    this.hasValidCode = true;
    return {
      warnings: Array.isArray(res.warnings) ? res.warnings.slice(0, 12).map(String) : [],
      mode: res.mode === 'arduino' ? 'arduino' : 'step',
    };
  }

  async reloadWithPinMap(pinMap: FirmwarePinMap): Promise<{ warnings: string[]; mode: 'step' | 'arduino' } | null> {
    this.lastPinMap = pinMap;
    if (!this.lastCode) return null;
    return this.loadCode(this.lastCode, pinMap);
  }

  async reset(): Promise<void> {
    this.slowStreak = 0;
    if (!this.hasValidCode) {
      throw new Error('No valid controller loaded. Fix the code and click Apply & Reset.');
    }
    if (!this.worker && this.lastCode) {
      await this.loadCode(this.lastCode, this.lastPinMap);
      return;
    }
    await this.call(
      { type: 'reset' },
      this.resetTimeoutMs,
      `Controller reset never returned (>${this.resetTimeoutMs}ms).`
    );
  }

  async step(
    sensors: Record<string, SensorReading>,
    info: ControllerInfo,
    budgetMs = this.stepBudgetMs
  ): Promise<{ command: ControlCommand; logs: string[]; execMs: number }> {
    if (!this.hasValidCode) {
      throw new Error('No valid controller loaded. Fix the code and click Apply & Reset.');
    }
    if (!this.worker && this.lastCode) {
      await this.loadCode(this.lastCode, this.lastPinMap);
    }
    const backstopMs = Math.max(200, budgetMs * this.backstopMultiplier);
    const res = (await this.call(
      { type: 'step', sensors, info },
      backstopMs,
      `Controller never returned (hard watchdog backstop after ${backstopMs}ms — possible infinite loop).`
    )) as { command: unknown; logs?: unknown; execMs?: unknown };

    const execMs = typeof res.execMs === 'number' && Number.isFinite(res.execMs) ? res.execMs : 0;
    if (execMs > budgetMs) {
      this.slowStreak += 1;
      if (this.slowStreak >= this.maxConsecutiveSlow) {
        this.recycleWorker();
        throw new Error(
          `Worker slow: ${this.maxConsecutiveSlow} consecutive steps exceeded ${budgetMs}ms budget (last step: ${execMs.toFixed(1)}ms).`
        );
      }
    } else {
      this.slowStreak = 0;
    }

    const command = validateCommandPayload(res.command);
    const logs = Array.isArray(res.logs)
      ? res.logs.slice(0, 20).map((l) => String(l).slice(0, 240))
      : [];

    return { command, logs, execMs };
  }

  destroy(): void {
    this.failAll(new Error('Runner destroyed'));
    this.recycleWorker();
  }
}