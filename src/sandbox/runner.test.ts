import { describe, it, expect } from 'vitest';
import { SandboxRunner, WorkerLike } from './runner';
import { ControllerInfo } from './compiler';
import { SensorReading } from '../sim/types';

class FakeWorker implements WorkerLike {
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onerror: ((ev: { message?: string }) => void) | null = null;
  terminated = false;
  handler: (msg: Record<string, unknown>, w: FakeWorker) => void;

  constructor(handler: (msg: Record<string, unknown>, w: FakeWorker) => void, readyDelayMs = 5) {
    this.handler = handler;
    setTimeout(() => {
      if (!this.terminated && this.onmessage) {
        this.onmessage({ data: { type: 'ready', token: 'test-token' } } as MessageEvent);
      }
    }, readyDelayMs);
  }

  emit(data: Record<string, unknown>, overrideToken?: string) {
    if (!this.terminated && this.onmessage) {
      const token = overrideToken !== undefined ? overrideToken : 'test-token';
      this.onmessage({ data: { ...data, token } } as MessageEvent);
    }
  }

  crash(message: string) {
    if (!this.terminated && this.onerror) {
      this.onerror({ message });
    }
  }

  postMessage(message: unknown) {
    if (this.terminated) return;
    this.handler(message as Record<string, unknown>, this);
  }

  terminate() {
    this.terminated = true;
  }
}

const dummySensors: Record<string, SensorReading> = {};
const dummyInfo: ControllerInfo = {
  simTimeMs: 10,
  dtMs: 10,
  batteryV: 8.0,
  corridorWidthMm: 250,
  robotWidthMm: 120,
  frontOverhangMm: 90,
  wheelAxleXMm: -25,
  driveType: '2wd',
  deadbandPwm: 45,
  driverDropV: 1.8,
  l298DropV: 1.8,
  frontSensorXMm: 88,
  sideSensorYMm: 58,
  sensorIds: [],
};

describe('SandboxRunner watchdog & worker recycling', () => {
  it('tolerates a single slow step and only terminates after two consecutive slow steps', async () => {
    const execSeq = [80, 10, 75, 85]; // 1st slow -> ok, 2nd fast resets streak, 3rd+4th slow -> error
    let stepIdx = 0;
    const workers: FakeWorker[] = [];

    const runner = new SandboxRunner({
      stepBudgetMs: 50,
      maxConsecutiveSlow: 2,
      workerFactory: () => {
        const fw = new FakeWorker((msg, w) => {
          if (msg.type === 'init') w.emit({ type: 'ok', id: msg.id, warnings: [], mode: 'step' });
          else if (msg.type === 'step') {
            const execMs = execSeq[stepIdx++] ?? 5;
            w.emit({ type: 'stepResult', id: msg.id, command: { pwmL: 100, pwmR: 100 }, logs: [], execMs });
          }
        });
        workers.push(fw);
        return fw;
      },
    });

    await runner.loadCode('function step(){ return {pwmL:0,pwmR:0}; }');
    await expect(runner.step(dummySensors, dummyInfo)).resolves.toMatchObject({ execMs: 80 });
    await expect(runner.step(dummySensors, dummyInfo)).resolves.toMatchObject({ execMs: 10 });
    await expect(runner.step(dummySensors, dummyInfo)).resolves.toMatchObject({ execMs: 75 });
    await expect(runner.step(dummySensors, dummyInfo)).rejects.toThrow(/Worker slow: 2 consecutive steps/);
    expect(workers[0].terminated).toBe(true);
    runner.destroy();
  });

  it('catches a true hang via the hard backstop with a distinct message and recycles the worker', async () => {
    const workers: FakeWorker[] = [];
    const runner = new SandboxRunner({
      stepBudgetMs: 20,
      backstopMultiplier: 2, // backstop clamps to 200 ms min
      workerFactory: () => {
        const fw = new FakeWorker((msg, w) => {
          if (msg.type === 'init') w.emit({ type: 'ok', id: msg.id, warnings: [], mode: 'step' });
          // Intentionally never reply to 'step' to simulate while(true){}
        });
        workers.push(fw);
        return fw;
      },
    });

    await runner.loadCode('function step(){ while(true){} }');
    await expect(runner.step(dummySensors, dummyInfo)).rejects.toThrow(/Controller never returned/);
    expect(workers[0].terminated).toBe(true);
    runner.destroy();
  });

  it('rejects cleanly on worker crash and allows recovery on next loadCode', async () => {
    let count = 0;
    const runner = new SandboxRunner({
      workerFactory: () => {
        const idx = count++;
        return new FakeWorker((msg, w) => {
          if (msg.type === 'init') w.emit({ type: 'ok', id: msg.id, warnings: [], mode: 'step' });
          else if (msg.type === 'step') {
            if (idx === 0) w.crash('Simulated OOM');
            else w.emit({ type: 'stepResult', id: msg.id, command: { pwmL: 50, pwmR: 50 }, logs: [], execMs: 2 });
          }
        });
      },
    });

    await runner.loadCode('function step(){ return {pwmL:0,pwmR:0}; }');
    await expect(runner.step(dummySensors, dummyInfo)).rejects.toThrow(/Worker crashed: Simulated OOM/);
    // Next step automatically spawns a fresh worker and reloads lastCode
    const ok = await runner.step(dummySensors, dummyInfo);
    expect(ok.command.pwmL).toBe(50);
    runner.destroy();
  });

  it('invalidates stale controller when empty or broken code fails to compile', async () => {
    const runner = new SandboxRunner({
      workerFactory: () =>
        new FakeWorker((msg, w) => {
          if (msg.type === 'init') {
            if (!String(msg.code || '').trim()) {
              w.emit({ type: 'error', id: msg.id, message: 'Controller must define step() or setup()/loop().' });
            } else {
              w.emit({ type: 'ok', id: msg.id, warnings: [], mode: 'step' });
            }
          } else if (msg.type === 'step') {
            w.emit({ type: 'stepResult', id: msg.id, command: { pwmL: 120, pwmR: 120 }, logs: [], execMs: 1 });
          }
        }),
    });

    await runner.loadCode('function step(){ return {pwmL:120,pwmR:120}; }');
    await expect(runner.step(dummySensors, dummyInfo)).resolves.toMatchObject({ command: { pwmL: 120 } });

    await expect(runner.loadCode('')).rejects.toThrow(/Controller must define/);
    await expect(runner.step(dummySensors, dummyInfo)).rejects.toThrow(/No valid controller loaded/);
    runner.destroy();
  });

  it('rejects forged worker messages with missing or invalid channel token and terminates worker', async () => {
    const workers: FakeWorker[] = [];
    const runner = new SandboxRunner({
      workerFactory: () => {
        const fw = new FakeWorker((msg, w) => {
          if (msg.type === 'init') w.emit({ type: 'ok', id: msg.id, warnings: [], mode: 'step' });
          else if (msg.type === 'step') {
            // Simulate a spoofed message from untrusted code lacking the secret token
            w.emit({ type: 'stepResult', id: msg.id, command: { pwmL: 255, pwmR: 255 }, logs: [], execMs: 1 }, 'forged-token');
          }
        });
        workers.push(fw);
        return fw;
      },
    });

    await runner.loadCode('function step(){ return {pwmL:0,pwmR:0}; }');
    await expect(runner.step(dummySensors, dummyInfo)).rejects.toThrow(/Sandbox security violation/);
    expect(workers[0].terminated).toBe(true);
    runner.destroy();
  });
});