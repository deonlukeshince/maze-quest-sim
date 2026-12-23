import { buildTrackFromGridMeta, generateGridMaze } from './gridMaze';
import { Checkpoint, RobotPose, Segment, SimConfig, TrackData, TrackPresetId, Vec2 } from './types';

type TrackCmd =
  | { kind: 'straight'; lenMm: number }
  | { kind: 'corner90'; dir: 1 | -1 }
  | { kind: 'arc'; radiusMm: number; angleDeg: number };

const PRESETS: Record<TrackPresetId, TrackCmd[]> = {
  mixed: [
    { kind: 'straight', lenMm: 700 },
    { kind: 'corner90', dir: 1 },
    { kind: 'straight', lenMm: 620 },
    { kind: 'arc', radiusMm: 270, angleDeg: -90 },
    { kind: 'straight', lenMm: 460 },
    { kind: 'corner90', dir: -1 },
    { kind: 'straight', lenMm: 520 },
    { kind: 'corner90', dir: 1 },
    { kind: 'straight', lenMm: 480 },
    { kind: 'arc', radiusMm: 240, angleDeg: 90 },
    { kind: 'straight', lenMm: 440 },
    { kind: 'arc', radiusMm: 240, angleDeg: 90 },
    { kind: 'straight', lenMm: 520 },
    { kind: 'arc', radiusMm: 220, angleDeg: -45 },
    { kind: 'arc', radiusMm: 220, angleDeg: 45 },
    { kind: 'straight', lenMm: 520 },
  ],
  chained90: [
    { kind: 'straight', lenMm: 550 },
    { kind: 'corner90', dir: 1 },
    { kind: 'straight', lenMm: 460 },
    { kind: 'corner90', dir: -1 },
    { kind: 'straight', lenMm: 480 },
    { kind: 'corner90', dir: -1 },
    { kind: 'straight', lenMm: 460 },
    { kind: 'corner90', dir: 1 },
    { kind: 'straight', lenMm: 520 },
    { kind: 'corner90', dir: 1 },
    { kind: 'straight', lenMm: 860 },
    { kind: 'corner90', dir: 1 },
    { kind: 'straight', lenMm: 500 },
  ],
  curves: [
    { kind: 'straight', lenMm: 500 },
    { kind: 'arc', radiusMm: 300, angleDeg: 90 },
    { kind: 'straight', lenMm: 300 },
    { kind: 'arc', radiusMm: 210, angleDeg: -90 },
    { kind: 'arc', radiusMm: 210, angleDeg: -90 },
    { kind: 'straight', lenMm: 380 },
    { kind: 'arc', radiusMm: 240, angleDeg: 135 },
    { kind: 'arc', radiusMm: 240, angleDeg: -45 },
    { kind: 'straight', lenMm: 500 },
  ],
};

function buildSpine(cmds: TrackCmd[]): Vec2[] {
  const pts: Vec2[] = [{ x: 0, y: 0 }];
  let x = 0;
  let y = 0;
  let heading = 0;

  for (const cmd of cmds) {
    if (cmd.kind === 'straight') {
      x += Math.cos(heading) * cmd.lenMm;
      y += Math.sin(heading) * cmd.lenMm;
      pts.push({ x, y });
    } else if (cmd.kind === 'corner90') {
      heading += (cmd.dir * Math.PI) / 2;
    } else if (cmd.kind === 'arc') {
      const sign = cmd.angleDeg >= 0 ? 1 : -1;
      const totalRad = (cmd.angleDeg * Math.PI) / 180;
      const steps = Math.max(4, Math.ceil(Math.abs(cmd.angleDeg) / 5));
      const nx = -Math.sin(heading) * sign;
      const ny = Math.cos(heading) * sign;
      const cx = x + nx * cmd.radiusMm;
      const cy = y + ny * cmd.radiusMm;
      const startPhi = Math.atan2(y - cy, x - cx);

      for (let i = 1; i <= steps; i++) {
        const phi = startPhi + (totalRad * i) / steps;
        x = cx + Math.cos(phi) * cmd.radiusMm;
        y = cy + Math.sin(phi) * cmd.radiusMm;
        pts.push({ x, y });
      }
      heading += totalRad;
    }
  }
  return pts;
}

export function computeBounds(segments: Segment[], fallbackPts: Vec2[] = []): { minX: number; minY: number; maxX: number; maxY: number } {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const s of segments) {
    minX = Math.min(minX, s.x1, s.x2);
    minY = Math.min(minY, s.y1, s.y2);
    maxX = Math.max(maxX, s.x1, s.x2);
    maxY = Math.max(maxY, s.y1, s.y2);
  }
  for (const p of fallbackPts) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  if (!Number.isFinite(minX)) return { minX: 0, minY: 0, maxX: 1600, maxY: 1200 };
  return { minX, minY, maxX, maxY };
}

export function sampleCheckpointsOnPolyline(
  pts: Vec2[],
  count: number,
  radiusMm: number,
  endFraction = 0.955
): Checkpoint[] {
  const n = Math.max(0, Math.min(30, Math.round(count)));
  if (n === 0 || pts.length < 2) return [];

  const cumLen: number[] = [0];
  for (let i = 1; i < pts.length; i++) {
    cumLen.push(cumLen[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
  }
  const totalLen = cumLen[cumLen.length - 1];
  if (totalLen < 1) return [];

  const sampleAt = (dist: number): Vec2 => {
    for (let i = 1; i < cumLen.length; i++) {
      if (cumLen[i] >= dist) {
        const span = cumLen[i] - cumLen[i - 1] || 1;
        const frac = (dist - cumLen[i - 1]) / span;
        return {
          x: Math.round(pts[i - 1].x + (pts[i].x - pts[i - 1].x) * frac),
          y: Math.round(pts[i - 1].y + (pts[i].y - pts[i - 1].y) * frac),
        };
      }
    }
    const last = pts[pts.length - 1];
    return { x: Math.round(last.x), y: Math.round(last.y) };
  };

  const checkpoints: Checkpoint[] = [];
  for (let k = 1; k <= n; k++) {
    const dist = (totalLen * endFraction * k) / n;
    const pos = sampleAt(dist);
    checkpoints.push({ id: k, x: pos.x, y: pos.y, radiusMm });
  }
  return checkpoints;
}

export function buildTrack(preset: TrackPresetId, corridorWidthMm = 250, checkpointCount = 9): TrackData {
  const halfW = corridorWidthMm / 2;
  const centerline = buildSpine(PRESETS[preset]);
  const leftPts: Vec2[] = [];
  const rightPts: Vec2[] = [];

  for (let i = 0; i < centerline.length; i++) {
    const p = centerline[i];
    if (i === 0) {
      const next = centerline[1];
      const len = Math.hypot(next.x - p.x, next.y - p.y) || 1;
      const nx = -(next.y - p.y) / len;
      const ny = (next.x - p.x) / len;
      leftPts.push({ x: p.x + nx * halfW, y: p.y + ny * halfW });
      rightPts.push({ x: p.x - nx * halfW, y: p.y - ny * halfW });
    } else if (i === centerline.length - 1) {
      const prev = centerline[i - 1];
      const len = Math.hypot(p.x - prev.x, p.y - prev.y) || 1;
      const nx = -(p.y - prev.y) / len;
      const ny = (p.x - prev.x) / len;
      leftPts.push({ x: p.x + nx * halfW, y: p.y + ny * halfW });
      rightPts.push({ x: p.x - nx * halfW, y: p.y - ny * halfW });
    } else {
      const prev = centerline[i - 1];
      const next = centerline[i + 1];
      const len1 = Math.hypot(p.x - prev.x, p.y - prev.y) || 1;
      const len2 = Math.hypot(next.x - p.x, next.y - p.y) || 1;
      const n1x = -(p.y - prev.y) / len1;
      const n1y = (p.x - prev.x) / len1;
      const n2x = -(next.y - p.y) / len2;
      const n2y = (next.x - p.x) / len2;

      const mx = n1x + n2x;
      const my = n1y + n2y;
      const mLenSq = mx * mx + my * my;
      const scale = mLenSq > 1e-6 ? (2 * halfW) / mLenSq : halfW;

      leftPts.push({ x: p.x + mx * scale, y: p.y + my * scale });
      rightPts.push({ x: p.x - mx * scale, y: p.y - my * scale });
    }
  }

  const segments: Segment[] = [];
  for (let i = 0; i < leftPts.length - 1; i++) {
    const reflL = i % 19 === 7 ? 0.35 : 0.92;
    const reflR = i % 23 === 11 ? 0.35 : 0.92;
    segments.push({ x1: leftPts[i].x, y1: leftPts[i].y, x2: leftPts[i + 1].x, y2: leftPts[i + 1].y, reflectivity: reflL });
    segments.push({ x1: rightPts[i].x, y1: rightPts[i].y, x2: rightPts[i + 1].x, y2: rightPts[i + 1].y, reflectivity: reflR });
  }
  segments.push({ x1: leftPts[0].x, y1: leftPts[0].y, x2: rightPts[0].x, y2: rightPts[0].y, reflectivity: 0.92 });

  const checkpoints = sampleCheckpointsOnPolyline(centerline, checkpointCount, halfW * 0.9, 9 / 9.4);

  return {
    mode: 'corridor',
    preset,
    corridorWidthMm,
    wallThicknessMm: 10,
    segments,
    centerline,
    checkpoints,
    startPose: { x: 165, y: 0, theta: 0 },
    finishPos: centerline[centerline.length - 1],
    finishRadiusMm: halfW * 0.9,
    bounds: computeBounds(segments),
  };
}

export function buildCustomTrack(
  customSegments: Segment[],
  startPose?: RobotPose,
  finishPos?: Vec2,
  corridorWidthMm = 250,
  customCheckpoints?: Checkpoint[]
): TrackData {
  const segments: Segment[] =
    customSegments.length > 0
      ? customSegments.map((s) => ({ ...s }))
      : [
          { x1: 0, y1: 0, x2: 1600, y2: 0, reflectivity: 0.92 },
          { x1: 1600, y1: 0, x2: 1600, y2: 1200, reflectivity: 0.92 },
          { x1: 1600, y1: 1200, x2: 0, y2: 1200, reflectivity: 0.92 },
          { x1: 0, y1: 1200, x2: 0, y2: 0, reflectivity: 0.92 },
          { x1: 0, y1: 250, x2: 1350, y2: 250, reflectivity: 0.92 },
          { x1: 250, y1: 500, x2: 1600, y2: 500, reflectivity: 0.92 },
          { x1: 0, y1: 750, x2: 1350, y2: 750, reflectivity: 0.92 },
          { x1: 250, y1: 1000, x2: 1600, y2: 1000, reflectivity: 0.92 },
        ];

  const start: RobotPose = startPose ? { ...startPose } : { x: 160, y: 125, theta: 0 };
  const finish: Vec2 = finishPos ? { ...finishPos } : { x: 1450, y: 1100 };
  const checkpoints = customCheckpoints ? customCheckpoints.map((c, i) => ({ ...c, id: i + 1 })) : [];

  return {
    mode: 'custom',
    preset: 'mixed',
    corridorWidthMm,
    wallThicknessMm: 10,
    segments,
    centerline: [],
    checkpoints,
    startPose: start,
    finishPos: finish,
    finishRadiusMm: corridorWidthMm * 0.45,
    bounds: computeBounds(segments, [start, finish, ...checkpoints]),
  };
}

export function buildTrackForConfig(cfg: SimConfig): TrackData {
  const cpCount = cfg.rules.checkpointCount;
  if (cfg.mazeMode === 'grid') return generateGridMaze(cfg.gridMaze, cpCount);
  if (cfg.mazeMode === 'custom') {
    return buildCustomTrack(
      cfg.customSegments,
      cfg.customStartPose,
      cfg.customFinishPos,
      cfg.corridorWidthMm,
      cfg.customCheckpoints
    );
  }
  return buildTrack(cfg.trackPreset, cfg.corridorWidthMm, cpCount);
}

export function autoDistributeCheckpoints(track: TrackData, count: number): TrackData {
  const radius = Math.max(40, track.corridorWidthMm * 0.45);
  const path =
    track.centerline.length >= 2
      ? track.centerline
      : [{ x: track.startPose.x, y: track.startPose.y }, { x: track.finishPos.x, y: track.finishPos.y }];
  const endFrac = track.mode === 'corridor' ? 9 / 9.4 : 0.9;
  const checkpoints = sampleCheckpointsOnPolyline(path, count, radius, endFrac);
  return { ...track, checkpoints };
}

export function addCheckpoint(track: TrackData, x: number, y: number, radiusMm?: number): TrackData {
  if (track.checkpoints.length >= 30) return track;
  const r = Math.max(20, Math.min(300, radiusMm ?? track.corridorWidthMm * 0.45));
  const next: Checkpoint[] = [
    ...track.checkpoints,
    { id: track.checkpoints.length + 1, x: Math.round(x), y: Math.round(y), radiusMm: Math.round(r) },
  ];
  return { ...track, checkpoints: next };
}

export function moveCheckpoint(track: TrackData, id: number, x: number, y: number): TrackData {
  const next = track.checkpoints.map((c) => (c.id === id ? { ...c, x: Math.round(x), y: Math.round(y) } : c));
  return { ...track, checkpoints: next };
}

export function updateCheckpoint(track: TrackData, id: number, patch: Partial<Checkpoint>): TrackData {
  const next = track.checkpoints.map((c) => {
    if (c.id !== id) return c;
    return {
      ...c,
      x: patch.x !== undefined && Number.isFinite(patch.x) ? Math.round(patch.x) : c.x,
      y: patch.y !== undefined && Number.isFinite(patch.y) ? Math.round(patch.y) : c.y,
      radiusMm:
        patch.radiusMm !== undefined && Number.isFinite(patch.radiusMm)
          ? Math.max(20, Math.min(300, Math.round(patch.radiusMm)))
          : c.radiusMm,
    };
  });
  return { ...track, checkpoints: next };
}

export function removeCheckpoint(track: TrackData, id: number): TrackData {
  const next = track.checkpoints
    .filter((c) => c.id !== id)
    .map((c, idx) => ({ ...c, id: idx + 1 }));
  return { ...track, checkpoints: next };
}

export function findCheckpointNear(track: TrackData, wx: number, wy: number, maxDistMm = 55): Checkpoint | null {
  let best: Checkpoint | null = null;
  let bestD = maxDistMm;
  for (const cp of track.checkpoints) {
    const d = Math.hypot(wx - cp.x, wy - cp.y);
    if (d <= bestD) {
      bestD = d;
      best = cp;
    }
  }
  return best;
}

export function toggleGridWallNear(track: TrackData, wx: number, wy: number, maxDistMm = 45): TrackData | null {
  if (!track.gridMeta) return null;
  const { rows, cols, cellWidthMm: cw, cellHeightMm: ch } = track.gridMeta;
  const hWalls = track.gridMeta.hWalls.map((row) => row.slice());
  const vWalls = track.gridMeta.vWalls.map((row) => row.slice());

  let bestKind: 'h' | 'v' | null = null;
  let bestR = 0;
  let bestC = 0;
  let bestDist = maxDistMm;

  for (let r = 1; r < rows; r++) {
    const dy = Math.abs(wy - r * ch);
    if (dy > bestDist) continue;
    const c = Math.floor(wx / cw);
    if (c >= 0 && c < cols) {
      const margin = Math.min(wx - c * cw, (c + 1) * cw - wx);
      if (margin > 15 && dy < bestDist) {
        bestDist = dy;
        bestKind = 'h';
        bestR = r;
        bestC = c;
      }
    }
  }

  for (let c = 1; c < cols; c++) {
    const dx = Math.abs(wx - c * cw);
    if (dx > bestDist) continue;
    const r = Math.floor(wy / ch);
    if (r >= 0 && r < rows) {
      const margin = Math.min(wy - r * ch, (r + 1) * ch - wy);
      if (margin > 15 && dx < bestDist) {
        bestDist = dx;
        bestKind = 'v';
        bestR = r;
        bestC = c;
      }
    }
  }

  if (!bestKind) return null;
  if (bestKind === 'h') hWalls[bestR][bestC] = !hWalls[bestR][bestC];
  else vWalls[bestR][bestC] = !vWalls[bestR][bestC];

  return buildTrackFromGridMeta(
    { ...track.gridMeta, hWalls, vWalls },
    track.wallThicknessMm,
    track.checkpoints.length
  );
}

export function removeWallSegmentNear(track: TrackData, wx: number, wy: number, maxDistMm = 40): TrackData | null {
  let bestIdx = -1;
  let bestD = maxDistMm;

  for (let i = 0; i < track.segments.length; i++) {
    const s = track.segments[i];
    const vx = s.x2 - s.x1;
    const vy = s.y2 - s.y1;
    const lenSq = vx * vx + vy * vy;
    const t = lenSq > 1e-9 ? Math.max(0, Math.min(1, ((wx - s.x1) * vx + (wy - s.y1) * vy) / lenSq)) : 0;
    const d = Math.hypot(wx - (s.x1 + t * vx), wy - (s.y1 + t * vy));
    if (d < bestD) {
      bestD = d;
      bestIdx = i;
    }
  }
  if (bestIdx < 0) return null;

  const segments = track.segments.filter((_, i) => i !== bestIdx);
  return {
    ...track,
    segments,
    bounds: computeBounds(segments, [track.startPose, track.finishPos]),
  };
}

export function addWallSegment(track: TrackData, seg: Segment): TrackData {
  const segments = [...track.segments, seg];
  return {
    ...track,
    segments,
    bounds: computeBounds(segments, [track.startPose, track.finishPos]),
  };
}