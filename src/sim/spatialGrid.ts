import { Segment } from './types';

export interface RayHit {
  distMm: number;
  x: number;
  y: number;
  nx: number;           // unit wall normal facing the incoming ray
  ny: number;
  incidenceRad: number; // 0 = perpendicular, PI/2 = grazing
  reflectivity: number;
}

export function intersectRaySegment(
  ox: number,
  oy: number,
  dx: number,
  dy: number,
  maxDist: number,
  seg: Segment
): RayHit | null {
  const ex = seg.x2 - seg.x1;
  const ey = seg.y2 - seg.y1;
  const denom = dx * ey - dy * ex;
  if (Math.abs(denom) < 1e-9) return null;

  const rx = seg.x1 - ox;
  const ry = seg.y1 - oy;
  const t = (rx * ey - ry * ex) / denom;
  if (t < 0 || t > maxDist) return null;

  const u = (rx * dy - ry * dx) / denom;
  if (u < 0 || u > 1) return null;

  const segLen = Math.hypot(ex, ey);
  if (segLen < 1e-9) return null;
  let nx = -ey / segLen;
  let ny = ex / segLen;
  if (dx * nx + dy * ny > 0) {
    nx = -nx;
    ny = -ny;
  }
  const cosInc = Math.min(1, Math.abs(dx * nx + dy * ny));

  return {
    distMm: t,
    x: ox + dx * t,
    y: oy + dy * t,
    nx,
    ny,
    incidenceRad: Math.acos(cosInc),
    reflectivity: seg.reflectivity,
  };
}

export class SpatialGrid {
  readonly cellSize: number;
  readonly segments: Segment[];
  private cells = new Map<string, number[]>();
  private visitedStamp: Int32Array;
  private stamp = 0;

  constructor(segments: Segment[], cellSize = 250) {
    this.cellSize = Math.max(50, cellSize);
    this.segments = segments;
    this.visitedStamp = new Int32Array(segments.length);

    for (let i = 0; i < segments.length; i++) {
      const s = segments[i];
      const minCx = Math.floor(Math.min(s.x1, s.x2) / this.cellSize);
      const maxCx = Math.floor(Math.max(s.x1, s.x2) / this.cellSize);
      const minCy = Math.floor(Math.min(s.y1, s.y2) / this.cellSize);
      const maxCy = Math.floor(Math.max(s.y1, s.y2) / this.cellSize);

      for (let cx = minCx; cx <= maxCx; cx++) {
        for (let cy = minCy; cy <= maxCy; cy++) {
          const key = `${cx},${cy}`;
          let bucket = this.cells.get(key);
          if (!bucket) {
            bucket = [];
            this.cells.set(key, bucket);
          }
          bucket.push(i);
        }
      }
    }
  }

  private nextStamp(): number {
    this.stamp += 1;
    if (this.stamp >= 0x7ffffff0) {
      this.visitedStamp.fill(0);
      this.stamp = 1;
    }
    return this.stamp;
  }

  queryAABB(minX: number, minY: number, maxX: number, maxY: number): Segment[] {
    const out: Segment[] = [];
    const st = this.nextStamp();
    const minCx = Math.floor(minX / this.cellSize);
    const maxCx = Math.floor(maxX / this.cellSize);
    const minCy = Math.floor(minY / this.cellSize);
    const maxCy = Math.floor(maxY / this.cellSize);

    for (let cx = minCx; cx <= maxCx; cx++) {
      for (let cy = minCy; cy <= maxCy; cy++) {
        const bucket = this.cells.get(`${cx},${cy}`);
        if (!bucket) continue;
        for (let k = 0; k < bucket.length; k++) {
          const idx = bucket[k];
          if (this.visitedStamp[idx] !== st) {
            this.visitedStamp[idx] = st;
            out.push(this.segments[idx]);
          }
        }
      }
    }
    return out;
  }

  raycast(ox: number, oy: number, angleRad: number, maxDist: number): RayHit | null {
    const dx = Math.cos(angleRad);
    const dy = Math.sin(angleRad);
    const cs = this.cellSize;
    const st = this.nextStamp();

    let cx = Math.floor(ox / cs);
    let cy = Math.floor(oy / cs);

    const stepX = dx > 1e-9 ? 1 : dx < -1e-9 ? -1 : 0;
    const stepY = dy > 1e-9 ? 1 : dy < -1e-9 ? -1 : 0;

    const tDeltaX = stepX !== 0 ? cs / Math.abs(dx) : Infinity;
    const tDeltaY = stepY !== 0 ? cs / Math.abs(dy) : Infinity;

    let tMaxX =
      stepX > 0
        ? ((cx + 1) * cs - ox) / dx
        : stepX < 0
        ? (cx * cs - ox) / dx
        : Infinity;
    let tMaxY =
      stepY > 0
        ? ((cy + 1) * cs - oy) / dy
        : stepY < 0
        ? (cy * cs - oy) / dy
        : Infinity;

    let best: RayHit | null = null;
    let bestT = maxDist;
    const maxSteps = Math.ceil((maxDist / cs) * 3) + 6;

    for (let step = 0; step < maxSteps; step++) {
      const bucket = this.cells.get(`${cx},${cy}`);
      if (bucket) {
        for (let k = 0; k < bucket.length; k++) {
          const idx = bucket[k];
          if (this.visitedStamp[idx] === st) continue;
          this.visitedStamp[idx] = st;
          const hit = intersectRaySegment(ox, oy, dx, dy, bestT, this.segments[idx]);
          if (hit && hit.distMm < bestT) {
            bestT = hit.distMm;
            best = hit;
          }
        }
      }

      const nextT = Math.min(tMaxX, tMaxY);
      if (bestT <= nextT || nextT > maxDist) break;

      if (tMaxX < tMaxY) {
        cx += stepX;
        tMaxX += tDeltaX;
      } else {
        cy += stepY;
        tMaxY += tDeltaY;
      }
    }

    return best;
  }
}