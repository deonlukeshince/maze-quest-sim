import { CompiledController, ControllerInfo } from '../sandbox/compiler';
import { SandboxRunner } from '../sandbox/runner';
import { generateGridMazeAsync } from './mazeAsync';
import { cloneTrackData } from './mazeLibrary';
import { createInitialDynamics, stepPhysics } from './physics';
import { MultiSensorSuite } from './sensors';
import { SpatialGrid } from './spatialGrid';
import {
  addCheckpoint,
  addWallSegment,
  autoDistributeCheckpoints,
  buildTrackForConfig,
  moveCheckpoint,
  removeCheckpoint,
  removeWallSegmentNear,
  toggleGridWallNear,
  updateCheckpoint,
} from './track';
import {
  BrakeMode,
  Checkpoint,
  ControlCommand,
  RobotDynamics,
  RobotPose,
  RunStats,
  Segment,
  SensorReading,
  SimConfig,
  TrackData,
  Vec2,
  sanitizeConfig,
} from './types';

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface TelemetryRow {
  tMs: number;
  x: number;
  y: number;
  thetaDeg: number;
  vMmS: number;
  clearanceMm: number;
  batteryV: number;
  currentA: number;
  slipRatio: number;
  driverTempC: number;
  pwmL: number;
  pwmR: number;
  state: string;
  sensors: Record<string, number>;
}

export interface SimSnapshot {
  track: TrackData;
  dynamics: RobotDynamics;
  sensors: Record<string, SensorReading>;
  command: ControlCommand;
  stats: RunStats;
  reachedCheckpoints: number[];
  trail: Vec2[];
  logs: string[];
  recentTelemetry: TelemetryRow[];
  lastContactFlashMs: number;
  generatingMaze: boolean;
  canUndo: boolean;
  canRedo: boolean;
  achievedRate: number;
  lastControlDtMs: number;
  lastStepExecMs: number;
  controllerMode: 'step' | 'arduino';
  controllerWarnings: string[];
  controllerReady: boolean;
}

const PHYSICS_HZ = 240;
const PHYSICS_DT = 1 / PHYSICS_HZ;
const TELEMETRY_PERIOD_MS = 40;
const CONTACT_COOLDOWN_MS = 450;
const DEFAULT_MAX_RUN_MS = 240_000;
const MAX_HISTORY = 50;

export class SimEngine {
  config: SimConfig;
  track: TrackData;
  grid: SpatialGrid;
  dynamics: RobotDynamics;
  sensorSuite: MultiSensorSuite;
  command: ControlCommand = { pwmL: 0, pwmR: 0, brakeMode: 'coast', debugState: 'IDLE' };
  stats: RunStats;
  trail: Vec2[] = [];
  telemetry: TelemetryRow[] = [];
  logs: string[] = [];
  generatingMaze = false;
  maxRunMs = DEFAULT_MAX_RUN_MS;

  private reachedCp = new Set<number>();
  private nextControlMs = 0;
  private lastControlTickMs = 0;
  private lastControlDtMs = 10;
  private lastStepExecMs = 0;
  private nextTelemetryMs = 0;
  private lastContactMs = -9999;
  private lastClearanceMm = 65;
  private lastTrailPos: Vec2 = { x: 0, y: 0 };
  private accumulatorSec = 0;
  private stepping = false;
  private destroyed = false;
  private runEpoch = 0;
  private mazeGenToken = 0;
  private undoStack: TrackData[] = [];
  private redoStack: TrackData[] = [];
  private commandQueue: ControlCommand[] = [];
  private lastSeenSensorSeq: Record<string, number> = {};
  private controlRng: () => number;
  private achievedRate = 0;
  private controllerMode: 'step' | 'arduino' = 'step';
  private controllerWarnings: string[] = [];
  private controllerReady: boolean;
  private runner: SandboxRunner | null;

  constructor(rawConfig: SimConfig, useWorker = true) {
    this.config = sanitizeConfig(rawConfig);
    this.controlRng = mulberry32(this.config.seed ^ 0x9e3779b9);
    this.track = buildTrackForConfig(this.config);
    this.grid = new SpatialGrid(this.track.segments, Math.max(150, this.track.corridorWidthMm));
    this.dynamics = createInitialDynamics(this.track.startPose, this.config.robot);
    this.sensorSuite = this.makeSensorSuite();
    this.sensorSuite.update(this.dynamics.pose, this.grid, 0, true);
    this.stats = this.makeInitialStats();
    this.trail = [{ x: this.dynamics.pose.x, y: this.dynamics.pose.y }];
    this.lastTrailPos = { x: this.dynamics.pose.x, y: this.dynamics.pose.y };
    this.runner = useWorker ? new SandboxRunner() : null;
    this.controllerReady = !useWorker;
  }

  private makeSensorSuite(): MultiSensorSuite {
    return new MultiSensorSuite(
      this.config.sensors,
      this.config.sensorInterleaved,
      this.config.seed,
      {
        ultrasonicCrosstalk: this.config.ultrasonicCrosstalk,
        ultrasonicMultipath: this.config.ultrasonicMultipath,
      }
    );
  }

  private makeInitialStats(): RunStats {
    return {
      simTimeMs: 0,
      wallTimeMs: 0,
      checkpointsReached: 0,
      totalCheckpoints: this.track.checkpoints.length,
      wallContacts: 0,
      maxWallContacts: this.config.rules.maxWallContacts,
      score: 0,
      status: 'IDLE',
      finishReason: 'none',
      minClearanceMm: Infinity,
      errorMessage: null,
    };
  }

  private buildControllerInfo(dtMs: number): ControllerInfo {
    const fMount = this.config.sensors.find((m) => m.id === 'F');
    const lMount = this.config.sensors.find((m) => m.id === 'L');
    const axleX = this.config.robot.wheelAxleXMm;
    return {
      simTimeMs: this.stats.simTimeMs,
      dtMs,
      batteryV: this.dynamics.batteryLoadedV,
      corridorWidthMm: this.track.corridorWidthMm,
      robotWidthMm: this.config.robot.widthMm,
      frontOverhangMm: this.config.robot.frontOverhangMm,
      wheelAxleXMm: axleX,
      driveType: this.config.robot.driveType,
      deadbandPwm: this.config.robot.deadbandPwm,
      driverDropV: this.config.robot.driverDropV,
      l298DropV: this.config.robot.driverDropV,
      frontSensorXMm: fMount ? fMount.xMm - axleX : this.config.robot.frontOverhangMm,
      sideSensorYMm: lMount ? Math.abs(lMount.yMm) : this.config.robot.widthMm * 0.48,
      sensorIds: this.config.sensors.map((s) => s.id),
    };
  }

  private applyActuationDelay(cmd: ControlCommand): void {
    const delayTicks = this.config.control.actuationDelayTicks;
    if (delayTicks <= 0) {
      this.command = cmd;
      return;
    }
    this.commandQueue.push(cmd);
    if (this.commandQueue.length > delayTicks) {
      this.command = this.commandQueue.shift()!;
    } else {
      this.command = {
        ...this.command,
        debugState: cmd.debugState,
        debugMetrics: cmd.debugMetrics,
      };
    }
  }

  private scheduleNextControlTick(snap: Record<string, SensorReading>, extraDelayMs = 0): void {
    const c = this.config.control;
    let blockingMs = 0;

    if (c.blockingSensorReads) {
      for (const sCfg of this.config.sensors) {
        const r = snap[sCfg.id];
        if (!r) continue;
        const prevSeq = this.lastSeenSensorSeq[sCfg.id] ?? -1;
        if (r.seq !== prevSeq) {
          this.lastSeenSensorSeq[sCfg.id] = r.seq;
          if (sCfg.type === 'tof') blockingMs += c.tofBlockingMs;
          else if (sCfg.type === 'ultrasonic') blockingMs += c.ultrasonicBlockingMs;
          else blockingMs += c.irBlockingMs;
        }
      }
      blockingMs = Math.min(25, blockingMs);
    } else {
      for (const sCfg of this.config.sensors) {
        const r = snap[sCfg.id];
        if (r) this.lastSeenSensorSeq[sCfg.id] = r.seq;
      }
    }

    const jitter = c.jitterMs > 0 ? (this.controlRng() * 2 - 1) * c.jitterMs : 0;
    const stepPeriod = Math.max(2, c.periodMs + blockingMs + jitter + Math.max(0, Math.min(5000, extraDelayMs)));
    this.nextControlMs = this.stats.simTimeMs + stepPeriod;
  }

  async loadCode(code: string): Promise<{ warnings: string[]; mode: 'step' | 'arduino' }> {
    if (!this.runner) return { warnings: [], mode: 'step' };
    this.runEpoch += 1;
    this.controllerReady = false;
    try {
      const res = await this.runner.loadCode(code, this.config.firmwarePins);
      this.controllerReady = true;
      this.controllerMode = res.mode;
      this.controllerWarnings = res.warnings;
      for (const w of res.warnings) {
        this.logs.push(`[WARN] ${w}`);
      }
      return res;
    } catch (err) {
      this.controllerReady = false;
      this.controllerWarnings = [];
      this.command = { pwmL: 0, pwmR: 0, brakeMode: 'coast', debugState: 'NO_CODE' };
      this.stats.status = 'ERROR';
      this.stats.finishReason = 'error';
      this.stats.errorMessage = err instanceof Error ? err.message : String(err);
      throw err;
    }
  }

  async applyConfig(nextRaw: SimConfig, forceRegenerateMaze = false): Promise<void> {
    this.runEpoch += 1;
    const prev = this.config;
    const next = sanitizeConfig(nextRaw);
    const gridChanged =
      next.gridMaze.rows !== prev.gridMaze.rows ||
      next.gridMaze.cols !== prev.gridMaze.cols ||
      next.gridMaze.cellWidthMm !== prev.gridMaze.cellWidthMm ||
      next.gridMaze.cellHeightMm !== prev.gridMaze.cellHeightMm ||
      next.gridMaze.loopPct !== prev.gridMaze.loopPct ||
      next.gridMaze.seed !== prev.gridMaze.seed;

    const topologyChanged =
      forceRegenerateMaze ||
      next.mazeMode !== prev.mazeMode ||
      (next.mazeMode === 'corridor' &&
        (next.trackPreset !== prev.trackPreset || next.corridorWidthMm !== prev.corridorWidthMm)) ||
      (next.mazeMode === 'grid' && gridChanged);

    const cpCountChanged = next.rules.checkpointCount !== prev.rules.checkpointCount;
    this.config = next;

    if (topologyChanged) {
      this.undoStack = [];
      this.redoStack = [];
      if (next.mazeMode === 'grid' && this.runner) {
        const token = ++this.mazeGenToken;
        this.generatingMaze = true;
        const generated = await generateGridMazeAsync(next.gridMaze, next.rules.checkpointCount);
        if (this.destroyed || token !== this.mazeGenToken) return;
        this.generatingMaze = false;
        this.track = generated;
        this.grid = new SpatialGrid(this.track.segments, Math.max(150, this.track.corridorWidthMm));
      } else {
        this.track = buildTrackForConfig(next);
        this.grid = new SpatialGrid(this.track.segments, Math.max(150, this.track.corridorWidthMm));
      }
    } else {
      if (next.mazeMode === 'grid' && next.gridMaze.wallThicknessMm !== prev.gridMaze.wallThicknessMm) {
        this.track = { ...this.track, wallThicknessMm: next.gridMaze.wallThicknessMm };
      }
      if (cpCountChanged) {
        this.commitTrackEdit(autoDistributeCheckpoints(this.track, next.rules.checkpointCount), true);
      }
    }

    // VER-05: Keep worker firmware pin map synced after JSON / ?cfg= config imports
    if (this.runner && JSON.stringify(next.firmwarePins) !== JSON.stringify(prev.firmwarePins)) {
      try {
        const res = await this.runner.reloadWithPinMap(next.firmwarePins);
        if (res) {
          this.controllerReady = true;
          this.controllerMode = res.mode;
          this.controllerWarnings = res.warnings;
        }
      } catch (err) {
        this.controllerReady = false;
        this.stats.status = 'ERROR';
        this.stats.finishReason = 'error';
        this.stats.errorMessage = err instanceof Error ? err.message : String(err);
      }
    }

    await this.restartRun();
  }

  private pushHistory(): void {
    this.undoStack.push(cloneTrackData(this.track));
    if (this.undoStack.length > MAX_HISTORY) this.undoStack.shift();
    this.redoStack = [];
  }

  beginBatchEdit(): void {
    this.pushHistory();
  }

  private commitTrackEdit(nextTrack: TrackData, recordHistory = true): void {
    if (recordHistory) this.pushHistory();
    this.track = nextTrack;
    this.grid = new SpatialGrid(this.track.segments, Math.max(150, this.track.corridorWidthMm));
    this.stats.totalCheckpoints = this.track.checkpoints.length;
    this.config = {
      ...this.config,
      mazeMode: nextTrack.mode,
      rules: { ...this.config.rules, checkpointCount: this.track.checkpoints.length },
    };
    this.sensorSuite.update(this.dynamics.pose, this.grid, this.stats.simTimeMs, true);
  }

  undoEdit(): boolean {
    const prev = this.undoStack.pop();
    if (!prev) return false;
    this.redoStack.push(cloneTrackData(this.track));
    this.commitTrackEdit(prev, false);
    this.dynamics = createInitialDynamics(this.track.startPose, this.config.robot);
    this.sensorSuite.update(this.dynamics.pose, this.grid, 0, true);
    return true;
  }

  redoEdit(): boolean {
    const next = this.redoStack.pop();
    if (!next) return false;
    this.undoStack.push(cloneTrackData(this.track));
    this.commitTrackEdit(next, false);
    this.dynamics = createInitialDynamics(this.track.startPose, this.config.robot);
    this.sensorSuite.update(this.dynamics.pose, this.grid, 0, true);
    return true;
  }

  async loadSavedTrack(saved: TrackData): Promise<void> {
    this.commitTrackEdit(cloneTrackData(saved), true);
    await this.restartRun();
  }

  editToggleGridWall(wx: number, wy: number): boolean {
    const updated = toggleGridWallNear(this.track, wx, wy);
    if (!updated) return false;
    this.commitTrackEdit(updated);
    return true;
  }

  editAddWall(seg: Segment): void {
    this.commitTrackEdit(addWallSegment(this.track, seg));
  }

  editRemoveWallNear(wx: number, wy: number): boolean {
    const updated = removeWallSegmentNear(this.track, wx, wy);
    if (!updated) return false;
    this.commitTrackEdit(updated);
    return true;
  }

  editSetStartPose(pose: RobotPose): void {
    this.commitTrackEdit({ ...this.track, startPose: { ...pose } });
    this.dynamics = createInitialDynamics(this.track.startPose, this.config.robot);
    this.sensorSuite.update(this.dynamics.pose, this.grid, 0, true);
  }

  editSetFinishPos(pos: Vec2): void {
    this.commitTrackEdit({ ...this.track, finishPos: { ...pos } });
  }

  editAddCheckpoint(x: number, y: number, radiusMm?: number): void {
    this.commitTrackEdit(addCheckpoint(this.track, x, y, radiusMm));
  }

  editMoveCheckpoint(id: number, x: number, y: number, recordHistory = false): void {
    this.commitTrackEdit(moveCheckpoint(this.track, id, x, y), recordHistory);
  }

  editUpdateCheckpoint(id: number, patch: Partial<Checkpoint>): void {
    this.commitTrackEdit(updateCheckpoint(this.track, id, patch), true);
  }

  editRemoveCheckpoint(id: number): void {
    this.commitTrackEdit(removeCheckpoint(this.track, id), true);
  }

  editAutoDistributeCheckpoints(count: number): void {
    this.commitTrackEdit(autoDistributeCheckpoints(this.track, count), true);
  }

  editClearCheckpoints(): void {
    this.commitTrackEdit({ ...this.track, checkpoints: [] }, true);
  }

  editClearWalls(): void {
    this.commitTrackEdit({
      ...this.track,
      mode: 'custom',
      gridMeta: undefined,
      segments: [],
      centerline: [],
    });
  }

  clearLogs(): void {
    this.logs = [];
  }

  async restartRun(): Promise<void> {
    this.runEpoch += 1;
    const prevErr = this.stats.errorMessage;
    this.controlRng = mulberry32(this.config.seed ^ 0x9e3779b9);
    this.dynamics = createInitialDynamics(this.track.startPose, this.config.robot);
    this.sensorSuite = this.makeSensorSuite();
    this.sensorSuite.update(this.dynamics.pose, this.grid, 0, true);
    this.command = { pwmL: 0, pwmR: 0, brakeMode: 'coast', debugState: this.controllerReady ? 'IDLE' : 'NO_CODE' };
    this.commandQueue = [];
    this.lastSeenSensorSeq = {};
    this.stats = this.makeInitialStats();
    this.reachedCp.clear();
    this.nextControlMs = 0;
    this.lastControlTickMs = 0;
    this.lastControlDtMs = this.config.control.periodMs;
    this.lastStepExecMs = 0;
    this.achievedRate = 0;
    this.nextTelemetryMs = 0;
    this.lastContactMs = -9999;
    this.lastClearanceMm = 65;
    this.accumulatorSec = 0;
    this.trail = [{ x: this.dynamics.pose.x, y: this.dynamics.pose.y }];
    this.lastTrailPos = { x: this.dynamics.pose.x, y: this.dynamics.pose.y };
    this.telemetry = [];
    this.logs = [];
    if (this.runner) {
      if (!this.controllerReady) {
        this.stats.status = 'ERROR';
        this.stats.finishReason = 'error';
        this.stats.errorMessage = prevErr || 'No valid controller loaded. Fix the code and click Apply & Reset.';
        return;
      }
      try {
        await this.runner.reset();
      } catch (err) {
        this.stats.status = 'ERROR';
        this.stats.finishReason = 'error';
        this.stats.errorMessage = err instanceof Error ? err.message : String(err);
      }
    }
  }

  private advanceOnePhysicsTick(): void {
    const brakeMode: BrakeMode = this.command.brakeMode ?? 'coast';
    const speedEstMmS = Math.hypot(this.dynamics.vMmS, this.dynamics.vLatMmS);
    const substeps = Math.min(
      8,
      Math.max(
        1,
        Math.ceil((speedEstMmS * PHYSICS_DT) / 2.0),
        Math.ceil((Math.abs(this.dynamics.omegaRadS) * PHYSICS_DT) / 0.04)
      )
    );
    const subDt = PHYSICS_DT / substeps;
    let col = { hit: false, minClearanceMm: Infinity };
    for (let s = 0; s < substeps; s++) {
      const subCol = stepPhysics(
        this.dynamics,
        this.command.pwmL,
        this.command.pwmR,
        brakeMode,
        this.config.robot,
        this.grid,
        subDt
      );
      if (subCol.hit) col.hit = true;
      if (subCol.minClearanceMm < col.minClearanceMm) col.minClearanceMm = subCol.minClearanceMm;
    }

    this.stats.simTimeMs += PHYSICS_DT * 1000;
    if (Number.isFinite(col.minClearanceMm)) {
      this.lastClearanceMm = col.minClearanceMm;
      if (col.minClearanceMm < this.stats.minClearanceMm) {
        this.stats.minClearanceMm = col.minClearanceMm;
      }
    }

    if (col.hit && this.stats.simTimeMs - this.lastContactMs >= CONTACT_COOLDOWN_MS) {
      this.lastContactMs = this.stats.simTimeMs;
      this.stats.wallContacts += 1;
      const limitLabel = this.config.rules.maxWallContacts > 0 ? `/${this.config.rules.maxWallContacts}` : '';
      this.logs.push(
        `[${(this.stats.simTimeMs / 1000).toFixed(2)}s] WALL CONTACT #${this.stats.wallContacts}${limitLabel} (-10 pts)`
      );
      if (this.logs.length > 200) this.logs.shift();
      if (this.config.rules.maxWallContacts > 0 && this.stats.wallContacts >= this.config.rules.maxWallContacts) {
        this.stats.status = 'DISQUALIFIED';
        this.stats.finishReason = 'disqualified';
        this.logs.push(
          `[${(this.stats.simTimeMs / 1000).toFixed(2)}s] DISQUALIFIED (${this.stats.wallContacts} contacts >= limit ${this.config.rules.maxWallContacts}).`
        );
      }
    }

    for (const cp of this.track.checkpoints) {
      if (this.reachedCp.has(cp.id)) continue;
      if (Math.hypot(this.dynamics.pose.x - cp.x, this.dynamics.pose.y - cp.y) <= cp.radiusMm) {
        this.reachedCp.add(cp.id);
        this.stats.checkpointsReached = this.reachedCp.size;
      }
    }

    this.stats.score = 20 * this.stats.checkpointsReached - 10 * this.stats.wallContacts;

    const dFinish = Math.hypot(
      this.dynamics.pose.x - this.track.finishPos.x,
      this.dynamics.pose.y - this.track.finishPos.y
    );
    if (dFinish <= this.track.finishRadiusMm && this.stats.simTimeMs > 1500) {
      this.stats.status = 'FINISHED';
      this.stats.finishReason = 'finished';
    } else if (this.stats.simTimeMs >= this.maxRunMs) {
      this.stats.status = 'TIMEOUT';
      this.stats.finishReason = 'timeout';
      this.logs.push(`[${(this.stats.simTimeMs / 1000).toFixed(2)}s] RUN TIMEOUT (${Math.round(this.maxRunMs / 1000)}s limit reached).`);
    }

    if (Math.hypot(this.dynamics.pose.x - this.lastTrailPos.x, this.dynamics.pose.y - this.lastTrailPos.y) >= 12) {
      this.lastTrailPos = { x: this.dynamics.pose.x, y: this.dynamics.pose.y };
      this.trail.push(this.lastTrailPos);
      if (this.trail.length > 5000) this.trail.shift();
    }

    this.sensorSuite.update(this.dynamics.pose, this.grid, this.stats.simTimeMs);
  }

  private pushTelemetry(snap: Record<string, SensorReading>): void {
    if (this.telemetry.length >= 6000) this.telemetry.shift();
    const sMap: Record<string, number> = {};
    for (const [id, r] of Object.entries(snap)) {
      sMap[id] = r.status === 'VALID' ? Number(r.distMm.toFixed(1)) : r.status === 'OPEN' ? r.maxRangeMm : -1;
    }
    this.telemetry.push({
      tMs: Math.round(this.stats.simTimeMs),
      x: Number(this.dynamics.pose.x.toFixed(1)),
      y: Number(this.dynamics.pose.y.toFixed(1)),
      thetaDeg: Number(((this.dynamics.pose.theta * 180) / Math.PI).toFixed(1)),
      vMmS: Number(this.dynamics.vMmS.toFixed(1)),
      clearanceMm: Number(Math.min(250, this.lastClearanceMm).toFixed(1)),
      batteryV: Number(this.dynamics.batteryLoadedV.toFixed(2)),
      currentA: Number(this.dynamics.currentA.toFixed(2)),
      slipRatio: Number(this.dynamics.slipRatio.toFixed(2)),
      driverTempC: Number(this.dynamics.driverTempC.toFixed(1)),
      pwmL: Math.round(this.command.pwmL),
      pwmR: Math.round(this.command.pwmR),
      state: this.command.debugState ?? '',
      sensors: sMap,
    });
  }

  async stepFrame(realDtSec: number, speedMult = 1): Promise<void> {
    if (this.stepping || this.generatingMaze) return;
    if (this.runner && !this.controllerReady) {
      this.stats.status = 'ERROR';
      this.stats.finishReason = 'error';
      this.stats.errorMessage = this.stats.errorMessage || 'No valid controller loaded. Fix the code and click Apply & Reset.';
      return;
    }
    if (
      this.stats.status === 'FINISHED' ||
      this.stats.status === 'TIMEOUT' ||
      this.stats.status === 'DISQUALIFIED' ||
      this.stats.status === 'ERROR'
    ) {
      return;
    }

    this.stepping = true;
    this.stats.status = 'RUNNING';
    const epoch = this.runEpoch;
    const simBeforeMs = this.stats.simTimeMs;
    const wallStartMs = performance.now();
    const frameDt = Math.min(0.05, Math.max(0, realDtSec));
    this.stats.wallTimeMs += frameDt * 1000;

    try {
      this.accumulatorSec += frameDt * speedMult;

      while (this.accumulatorSec >= PHYSICS_DT && this.stats.status === 'RUNNING') {
        if (this.stats.simTimeMs + 1e-4 >= this.nextControlMs && this.runner) {
          const snap = this.sensorSuite.getSnapshot();
          const elapsedDt =
            this.stats.simTimeMs > 0
              ? Math.max(2, this.stats.simTimeMs - this.lastControlTickMs)
              : this.config.control.periodMs;
          this.lastControlTickMs = this.stats.simTimeMs;
          this.lastControlDtMs = elapsedDt;

          const res = await this.runner.step(snap, this.buildControllerInfo(elapsedDt), 60);
          if (epoch !== this.runEpoch || this.destroyed) return;

          this.lastStepExecMs = res.execMs;
          this.applyActuationDelay(res.command);
          for (const line of res.logs) {
            this.logs.push(`[${(this.stats.simTimeMs / 1000).toFixed(2)}s] ${line}`);
            if (this.logs.length > 200) this.logs.shift();
          }
          if (this.stats.simTimeMs + 1e-4 >= this.nextTelemetryMs) {
            this.pushTelemetry(snap);
            this.nextTelemetryMs += TELEMETRY_PERIOD_MS;
          }
          this.scheduleNextControlTick(snap, res.command.delayMs ?? 0);
        }
        this.advanceOnePhysicsTick();
        this.accumulatorSec -= PHYSICS_DT;
      }
    } catch (err) {
      if (epoch !== this.runEpoch || this.destroyed) return;
      this.stats.status = 'ERROR';
      this.stats.finishReason = 'error';
      this.stats.errorMessage = err instanceof Error ? err.message : String(err);
      this.logs.push(`[ERROR] ${this.stats.errorMessage}`);
    } finally {
      if (epoch === this.runEpoch && !this.destroyed) {
        const simDeltaSec = (this.stats.simTimeMs - simBeforeMs) / 1000;
        const wallEffSec = Math.max(frameDt, (performance.now() - wallStartMs) / 1000, 0.004);
        const instantRate = simDeltaSec / wallEffSec;
        this.achievedRate = this.achievedRate === 0 ? instantRate : this.achievedRate * 0.8 + instantRate * 0.2;
      }
      this.stepping = false;
    }
  }

  runHeadless(controller: CompiledController, maxSimSec: number): RunStats {
    const t0 = performance.now();
    controller.reset();
    this.controllerReady = true;
    this.controllerMode = controller.mode;
    this.controllerWarnings = controller.warnings;
    this.stats.status = 'RUNNING';
    const maxMs = maxSimSec * 1000;

    while (this.stats.status === 'RUNNING' && this.stats.simTimeMs < maxMs) {
      if (this.stats.simTimeMs + 1e-4 >= this.nextControlMs) {
        const snap = this.sensorSuite.getSnapshot();
        const elapsedDt =
          this.stats.simTimeMs > 0
            ? Math.max(2, this.stats.simTimeMs - this.lastControlTickMs)
            : this.config.control.periodMs;
        this.lastControlTickMs = this.stats.simTimeMs;
        this.lastControlDtMs = elapsedDt;

        const res = controller.step(snap, this.buildControllerInfo(elapsedDt));
        this.applyActuationDelay(res.command);
        if (this.stats.simTimeMs + 1e-4 >= this.nextTelemetryMs) {
          this.pushTelemetry(snap);
          this.nextTelemetryMs += TELEMETRY_PERIOD_MS;
        }
        this.scheduleNextControlTick(snap, res.command.delayMs ?? 0);
      }
      this.advanceOnePhysicsTick();
    }
    this.stats.wallTimeMs = performance.now() - t0;
    return { ...this.stats };
  }

  getSnapshot(): SimSnapshot {
    return {
      track: this.track,
      dynamics: { ...this.dynamics, pose: { ...this.dynamics.pose } },
      sensors: this.sensorSuite.getSnapshot(),
      command: { ...this.command },
      stats: { ...this.stats },
      reachedCheckpoints: Array.from(this.reachedCp),
      trail: this.trail,
      logs: this.logs.slice(-60),
      recentTelemetry: this.telemetry.slice(-240),
      lastContactFlashMs: this.lastContactMs,
      generatingMaze: this.generatingMaze,
      canUndo: this.undoStack.length > 0,
      canRedo: this.redoStack.length > 0,
      achievedRate: this.achievedRate,
      lastControlDtMs: this.lastControlDtMs,
      lastStepExecMs: this.lastStepExecMs,
      controllerMode: this.controllerMode,
      controllerWarnings: this.controllerWarnings,
      controllerReady: this.controllerReady,
    };
  }

  exportTelemetryCsv(): string {
    const sIds = this.config.sensors.map((s) => s.id);
    const header = [
      'tMs', 'x', 'y', 'thetaDeg', 'vMmS', 'clearanceMm',
      'batteryV', 'currentA', 'slipRatio', 'driverTempC',
      ...sIds, 'pwmL', 'pwmR', 'state',
    ].join(',');
    const rows = this.telemetry.map((r) =>
      [
        r.tMs, r.x, r.y, r.thetaDeg, r.vMmS, r.clearanceMm,
        r.batteryV, r.currentA, r.slipRatio, r.driverTempC,
        ...sIds.map((id) => r.sensors[id] ?? ''),
        r.pwmL, r.pwmR, r.state,
      ].join(',')
    );
    return [header, ...rows].join('\n');
  }

  destroy(): void {
    this.destroyed = true;
    this.runEpoch += 1;
    if (this.runner) this.runner.destroy();
  }
}