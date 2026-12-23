import { Checkpoint, GridMazeConfig, GridWallMeta, Segment, TrackData, Vec2 } from './types';

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function gridMetaToSegments(meta: GridWallMeta): Segment[] {
  const segments: Segment[] = [];
  const { rows, cols, cellWidthMm: cw, cellHeightMm: ch, hWalls, vWalls } = meta;

  for (let r = 0; r <= rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (hWalls[r][c]) {
        const refl = (r * 7 + c * 13) % 19 === 5 ? 0.35 : 0.92;
        segments.push({ x1: c * cw, y1: r * ch, x2: (c + 1) * cw, y2: r * ch, reflectivity: refl });
      }
    }
  }
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c <= cols; c++) {
      if (vWalls[r][c]) {
        const refl = (r * 11 + c * 5) % 23 === 7 ? 0.35 : 0.92;
        segments.push({ x1: c * cw, y1: r * ch, x2: c * cw, y2: (r + 1) * ch, reflectivity: refl });
      }
    }
  }
  return segments;
}

function bfsPath(meta: GridWallMeta): [number, number][] {
  const { rows, cols, hWalls, vWalls } = meta;
  const visited: boolean[][] = Array.from({ length: rows }, () => Array(cols).fill(false));
  const parent: ([number, number] | null)[][] = Array.from({ length: rows }, () => Array(cols).fill(null));
  const queue: [number, number][] = [[0, 0]];
  visited[0][0] = true;

  let head = 0;
  while (head < queue.length) {
    const [r, c] = queue[head++];
    if (r === rows - 1 && c === cols - 1) break;

    const neighbors: [number, number, boolean][] = [
      [r + 1, c, r + 1 < rows && !hWalls[r + 1][c]],
      [r - 1, c, r - 1 >= 0 && !hWalls[r][c]],
      [r, c + 1, c + 1 < cols && !vWalls[r][c + 1]],
      [r, c - 1, c - 1 >= 0 && !vWalls[r][c]],
    ];

    for (const [nr, nc, open] of neighbors) {
      if (open && !visited[nr][nc]) {
        visited[nr][nc] = true;
        parent[nr][nc] = [r, c];
        queue.push([nr, nc]);
      }
    }
  }

  if (!visited[rows - 1][cols - 1]) return [[0, 0]];
  const path: [number, number][] = [];
  let cur: [number, number] | null = [rows - 1, cols - 1];
  while (cur) {
    path.push(cur);
    cur = parent[cur[0]][cur[1]];
  }
  path.reverse();
  return path;
}

function distributeAlongPath(pts: Vec2[], count: number, radiusMm: number): Checkpoint[] {
  const n = Math.max(0, Math.min(30, Math.round(count)));
  if (n === 0 || pts.length < 2) return [];
  const cum: number[] = [0];
  for (let i = 1; i < pts.length; i++) {
    cum.push(cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
  }
  const total = cum[cum.length - 1];
  if (total < 1) return [];

  const checkpoints: Checkpoint[] = [];
  for (let k = 1; k <= n; k++) {
    const target = (total * k) / (n + 1);
    let pos = pts[pts.length - 1];
    for (let i = 1; i < cum.length; i++) {
      if (cum[i] >= target) {
        const span = cum[i] - cum[i - 1] || 1;
        const f = (target - cum[i - 1]) / span;
        pos = {
          x: Math.round(pts[i - 1].x + (pts[i].x - pts[i - 1].x) * f),
          y: Math.round(pts[i - 1].y + (pts[i].y - pts[i - 1].y) * f),
        };
        break;
      }
    }
    checkpoints.push({ id: k, x: pos.x, y: pos.y, radiusMm });
  }
  return checkpoints;
}

export function buildTrackFromGridMeta(
  meta: GridWallMeta,
  wallThicknessMm: number,
  checkpointCount = 9
): TrackData {
  const { rows, cols, cellWidthMm: cw, cellHeightMm: ch } = meta;
  const segments = gridMetaToSegments(meta);
  const pathCells = bfsPath(meta);
  const centerline: Vec2[] = pathCells.map(([r, c]) => ({
    x: (c + 0.5) * cw,
    y: (r + 0.5) * ch,
  }));

  let startTheta = 0;
  if (pathCells.length >= 2) {
    startTheta = Math.atan2(
      centerline[1].y - centerline[0].y,
      centerline[1].x - centerline[0].x
    );
  } else if (!meta.vWalls[0][1]) {
    startTheta = 0;
  } else if (!meta.hWalls[1][0]) {
    startTheta = Math.PI / 2;
  }

  const radius = Math.min(cw, ch) * 0.42;
  const checkpoints = distributeAlongPath(centerline, checkpointCount, radius);
  const finishPos: Vec2 = { x: (cols - 0.5) * cw, y: (rows - 0.5) * ch };

  return {
    mode: 'grid',
    preset: 'mixed',
    corridorWidthMm: Math.min(cw, ch),
    wallThicknessMm,
    segments,
    centerline,
    checkpoints,
    startPose: { x: 0.5 * cw, y: 0.5 * ch, theta: startTheta },
    finishPos,
    finishRadiusMm: radius,
    bounds: { minX: 0, minY: 0, maxX: cols * cw, maxY: rows * ch },
    gridMeta: meta,
  };
}

export function generateGridMaze(cfg: GridMazeConfig, checkpointCount = 9): TrackData {
  const { rows, cols, cellWidthMm, cellHeightMm, wallThicknessMm, loopPct, seed } = cfg;
  const rng = mulberry32(seed);

  const hWalls: boolean[][] = Array.from({ length: rows + 1 }, () => Array(cols).fill(true));
  const vWalls: boolean[][] = Array.from({ length: rows }, () => Array(cols + 1).fill(true));
  const visited: boolean[][] = Array.from({ length: rows }, () => Array(cols).fill(false));

  const stack: [number, number][] = [[0, 0]];
  visited[0][0] = true;

  while (stack.length > 0) {
    const [r, c] = stack[stack.length - 1];
    const dirs: [number, number, 'U' | 'D' | 'R' | 'L'][] = [];
    if (r + 1 < rows && !visited[r + 1][c]) dirs.push([r + 1, c, 'U']);
    if (r - 1 >= 0 && !visited[r - 1][c]) dirs.push([r - 1, c, 'D']);
    if (c + 1 < cols && !visited[r][c + 1]) dirs.push([r, c + 1, 'R']);
    if (c - 1 >= 0 && !visited[r][c - 1]) dirs.push([r, c - 1, 'L']);

    if (dirs.length === 0) {
      stack.pop();
      continue;
    }

    const [nr, nc, d] = dirs[Math.floor(rng() * dirs.length)];
    if (d === 'U') hWalls[r + 1][c] = false;
    else if (d === 'D') hWalls[r][c] = false;
    else if (d === 'R') vWalls[r][c + 1] = false;
    else if (d === 'L') vWalls[r][c] = false;

    visited[nr][nc] = true;
    stack.push([nr, nc]);
  }

  const prob = Math.max(0, Math.min(0.5, loopPct / 100));
  if (prob > 0) {
    for (let r = 1; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        if (hWalls[r][c] && rng() < prob) hWalls[r][c] = false;
      }
    }
    for (let r = 0; r < rows; r++) {
      for (let c = 1; c < cols; c++) {
        if (vWalls[r][c] && rng() < prob) vWalls[r][c] = false;
      }
    }
  }

  return buildTrackFromGridMeta(
    { rows, cols, cellWidthMm, cellHeightMm, hWalls, vWalls },
    wallThicknessMm,
    checkpointCount
  );
}