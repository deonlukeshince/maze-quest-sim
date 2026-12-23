import { RayHit, SpatialGrid } from './spatialGrid';
import { RobotPose, SensorConfig, SensorReading } from './types';

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface SensorSuiteOptions {
  ultrasonicCrosstalk?: boolean;
  ultrasonicMultipath?: boolean;
}

export class MultiSensorSuite {
  private configs: SensorConfig[];
  private interleaved: boolean;
  private crosstalkEnabled: boolean;
  private multipathEnabled: boolean;
  private rng: () => number;
  private readings: Record<string, SensorReading> = {};
  private nextReadMs: Record<string, number> = {};
  private periodMs: Record<string, number> = {};
  private lastFireMs: Record<string, number> = {};
  private lastRawDistMm: Record<string, number> = {};

  constructor(
    configs: SensorConfig[],
    interleaved: boolean,
    seed: number,
    options: SensorSuiteOptions = {}
  ) {
    this.configs = configs.map((c) => ({ ...c }));
    this.interleaved = interleaved;
    this.crosstalkEnabled = Boolean(options.ultrasonicCrosstalk);
    this.multipathEnabled = Boolean(options.ultrasonicMultipath);
    this.rng = mulberry32(seed);

    const count = Math.max(1, this.configs.length);
    const usSensors = this.configs.filter((c) => c.type === 'ultrasonic');
    const hasFrontUs = usSensors.some((u) => u.id === 'F');
    const nonFrontUs = usSensors.filter((u) => u.id !== 'F');

    this.configs.forEach((c, idx) => {
      this.readings[c.id] = {
        id: c.id,
        type: c.type,
        distMm: -1,
        status: 'INVALID',
        timestampMs: -1,
        seq: 0,
        origin: { x: 0, y: 0 },
        worldAngleRad: 0,
        fovDeg: c.fovDeg,
        maxRangeMm: c.maxRangeMm,
        timingBudgetMs: c.timingBudgetMs,
        hitPoint: null,
        artifact: 'none',
      };

      if (!interleaved) {
        this.nextReadMs[c.id] = 0;
        this.periodMs[c.id] = c.timingBudgetMs;
      } else if (c.type === 'ultrasonic') {
        // Guarantee non-overlapping acoustic slots (>= 35ms apart, > 28ms echo window)
        const slot = Math.max(35, c.timingBudgetMs);
        if (hasFrontUs && usSensors.length <= 3) {
          if (c.id === 'F') {
            this.nextReadMs[c.id] = 0;
            this.periodMs[c.id] = slot * 2;
          } else {
            const otherIdx = nonFrontUs.findIndex((u) => u.id === c.id);
            this.nextReadMs[c.id] = slot * (1 + otherIdx * 2);
            this.periodMs[c.id] = slot * 4;
          }
        } else {
          const uIdx = usSensors.findIndex((u) => u.id === c.id);
          this.nextReadMs[c.id] = uIdx * slot;
          this.periodMs[c.id] = Math.max(slot * 3, usSensors.length * slot);
        }
      } else {
        this.nextReadMs[c.id] = (idx * c.timingBudgetMs) / count;
        this.periodMs[c.id] = c.id === 'F' ? c.timingBudgetMs * 2 : c.timingBudgetMs * 4;
      }

      this.lastFireMs[c.id] = -9999;
      this.lastRawDistMm[c.id] = c.maxRangeMm;
    });
  }

  private gaussian(): number {
    const u1 = Math.max(1e-7, this.rng());
    const u2 = this.rng();
    return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  }

  private angleDiffDeg(a: number, b: number): number {
    const d = Math.abs(a - b) % 360;
    return d > 180 ? 360 - d : d;
  }

  private measureOne(cfg: SensorConfig, pose: RobotPose, grid: SpatialGrid, nowMs: number): SensorReading {
    const c = Math.cos(pose.theta);
    const s = Math.sin(pose.theta);
    const ox = pose.x + cfg.xMm * c - cfg.yMm * s;
    const oy = pose.y + cfg.xMm * s + cfg.yMm * c;
    const baseAngle = pose.theta + (cfg.angleDeg * Math.PI) / 180;

    const n = cfg.coneRays;
    const halfFovRad = ((cfg.fovDeg * Math.PI) / 180) * 0.5;

    let bestHit: RayHit | null = null;
    let bestRayAngle = baseAngle;

    for (let i = 0; i < n; i++) {
      const frac = n === 1 ? 0 : (i / (n - 1)) * 2 - 1;
      const rayAngle = baseAngle + frac * halfFovRad;
      const hit = grid.raycast(ox, oy, rayAngle, cfg.maxRangeMm);
      if (!hit) continue;
      // Per-ray ultrasonic specular bounce-away: grazing edge rays (>60 deg) reflect away
      // down the corridor instead of returning to the transducer, preventing side-wall blinding.
      if (cfg.type === 'ultrasonic' && hit.incidenceRad > 1.05) {
        if (this.rng() < Math.min(0.96, 0.55 + (hit.incidenceRad - 1.05) * 1.6)) {
          continue;
        }
      }
      if (!bestHit || hit.distMm < bestHit.distMm) {
        bestHit = hit;
        bestRayAngle = rayAngle;
      }
    }

    const prev = this.readings[cfg.id];
    const seq = (prev?.seq ?? 0) + 1;
    const prevFireTime = this.lastFireMs[cfg.id];
    this.lastFireMs[cfg.id] = nowMs;

    if (!bestHit || bestHit.distMm > cfg.maxRangeMm) {
      this.lastRawDistMm[cfg.id] = cfg.maxRangeMm;
      return {
        id: cfg.id,
        type: cfg.type,
        distMm: cfg.maxRangeMm,
        status: 'OPEN',
        timestampMs: nowMs,
        seq,
        origin: { x: ox, y: oy },
        worldAngleRad: baseAngle,
        fovDeg: cfg.fovDeg,
        maxRangeMm: cfg.maxRangeMm,
        timingBudgetMs: cfg.timingBudgetMs,
        hitPoint: null,
        artifact: 'none',
      };
    }

    let bestDist = bestHit.distMm;
    const bestIncidence = bestHit.incidenceRad;
    const bestReflectivity = bestHit.reflectivity;
    const bestPoint = { x: bestHit.x, y: bestHit.y };
    this.lastRawDistMm[cfg.id] = bestDist;

    let invalidChance = cfg.dropoutProb;
    let surfaceBiasMm = 0;
    let artifact: 'none' | 'crosstalk' | 'multipath' = 'none';

    if (cfg.type === 'ultrasonic') {
      // Concave-corner double-bounce multipath return
      if (this.multipathEnabled && bestIncidence > 0.38 && bestIncidence < 1.25) {
        const dx = Math.cos(bestRayAngle);
        const dy = Math.sin(bestRayAngle);
        const dot = dx * bestHit.nx + dy * bestHit.ny;
        const rdx = dx - 2 * dot * bestHit.nx;
        const rdy = dy - 2 * dot * bestHit.ny;
        const reflAngle = Math.atan2(rdy, rdx);
        const bounce = grid.raycast(
          bestHit.x + bestHit.nx * 1.5,
          bestHit.y + bestHit.ny * 1.5,
          reflAngle,
          Math.max(40, cfg.maxRangeMm - bestDist)
        );
        if (bounce && bounce.distMm > 15 && bounce.distMm < 450 && this.rng() < 0.38) {
          const returnLeg = Math.hypot(bounce.x - ox, bounce.y - oy);
          const doubleBounceDist = 0.5 * (bestDist + bounce.distMm + returnLeg);
          if (doubleBounceDist > bestDist + 10 && doubleBounceDist <= cfg.maxRangeMm) {
            bestDist = doubleBounceDist;
            artifact = 'multipath';
          }
        }
      }

      // Ultrasonic cross-talk when two ultrasonic sensors fire within the same ~28 ms window
      if (this.crosstalkEnabled && artifact === 'none' && prevFireTime >= 0) {
        const overlappingPeers = this.configs.filter((other) => {
          if (other.id === cfg.id || other.type !== 'ultrasonic') return false;
          const dtFire = Math.abs(nowMs - this.lastFireMs[other.id]);
          const angSep = this.angleDiffDeg(cfg.angleDeg, other.angleDeg);
          return dtFire <= 28 && angSep <= 140 && this.lastRawDistMm[other.id] < other.maxRangeMm;
        });

        if (overlappingPeers.length > 0 && this.rng() < 0.42) {
          const peer = overlappingPeers[Math.floor(this.rng() * overlappingPeers.length)];
          const peerDist = this.lastRawDistMm[peer.id];
          bestDist = Math.max(cfg.minRangeMm, Math.min(cfg.maxRangeMm, peerDist * (0.45 + 0.65 * this.rng())));
          artifact = 'crosstalk';
        }
      }
    } else if (cfg.type === 'tof') {
      if (bestIncidence > 1.32) invalidChance += (bestIncidence - 1.32) * 1.4;
      if (bestReflectivity < 0.5) invalidChance += 0.08;
    } else if (cfg.type === 'ir') {
      if (bestReflectivity < 0.5) {
        invalidChance += 0.14;
        surfaceBiasMm = 18;
      }
    }

    if (this.rng() < invalidChance || bestDist < cfg.minRangeMm) {
      return {
        id: cfg.id,
        type: cfg.type,
        distMm: -1,
        status: 'INVALID',
        timestampMs: nowMs,
        seq,
        origin: { x: ox, y: oy },
        worldAngleRad: baseAngle,
        fovDeg: cfg.fovDeg,
        maxRangeMm: cfg.maxRangeMm,
        timingBudgetMs: cfg.timingBudgetMs,
        hitPoint: bestPoint,
        artifact: 'none',
      };
    }

    const distNoiseScale = cfg.type === 'ultrasonic' ? 0.01 : 0.008;
    const rangeNoise = this.gaussian() * (cfg.noiseMm + bestDist * distNoiseScale);
    const measured = Math.max(cfg.minRangeMm, bestDist + cfg.offsetMm + surfaceBiasMm + rangeNoise);

    return {
      id: cfg.id,
      type: cfg.type,
      distMm: measured,
      status: 'VALID',
      timestampMs: nowMs,
      seq,
      origin: { x: ox, y: oy },
      worldAngleRad: baseAngle,
      fovDeg: cfg.fovDeg,
      maxRangeMm: cfg.maxRangeMm,
      timingBudgetMs: cfg.timingBudgetMs,
      hitPoint: bestPoint,
      artifact,
    };
  }

  update(pose: RobotPose, grid: SpatialGrid, nowMs: number, forceAll = false): boolean {
    let updated = false;
    for (let i = 0; i < this.configs.length; i++) {
      const cfg = this.configs[i];
      if (forceAll || nowMs + 1e-6 >= this.nextReadMs[cfg.id]) {
        this.readings[cfg.id] = this.measureOne(cfg, pose, grid, nowMs);
        if (!forceAll) this.nextReadMs[cfg.id] = nowMs + this.periodMs[cfg.id];
        updated = true;
      }
    }
    return updated;
  }

  getSnapshot(): Record<string, SensorReading> {
    const out: Record<string, SensorReading> = {};
    for (const cfg of this.configs) {
      out[cfg.id] = { ...this.readings[cfg.id] };
    }
    return out;
  }
}