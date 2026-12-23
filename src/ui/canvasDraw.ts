import { getWorldPolygon, getWorldWheels, localToWorld } from '../sim/physics';
import { SimSnapshot } from '../sim/engine';
import { SimConfig, Vec2 } from '../sim/types';

export interface ViewTransform {
  w: number;
  h: number;
  scale: number;
  cx: number;
  cy: number;
}

export interface DrawOptions {
  snapshot: SimSnapshot;
  config: SimConfig;
  view: ViewTransform;
  draftStart: Vec2 | null;
  draftEnd: Vec2 | null;
  draftIsStart: boolean;
  darkWallBrush: boolean;
  checkpointEditMode: boolean;
}

export function drawSimulationScene(ctx: CanvasRenderingContext2D, opts: DrawOptions): void {
  const { snapshot, config, view, draftStart, draftEnd, draftIsStart, darkWallBrush, checkpointEditMode } = opts;
  const { track, dynamics, sensors, trail, reachedCheckpoints, stats, lastContactFlashMs } = snapshot;

  ctx.fillStyle = '#0b1120';
  ctx.fillRect(0, 0, view.w, view.h);

  ctx.save();
  ctx.translate(view.w * 0.5, view.h * 0.5);
  ctx.scale(view.scale, -view.scale);
  ctx.translate(-view.cx, -view.cy);

  // Background grid
  const stepX = track.gridMeta?.cellWidthMm ?? 250;
  const stepY = track.gridMeta?.cellHeightMm ?? 250;
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.09)';
  ctx.lineWidth = 1 / view.scale;
  const gx0 = Math.floor((track.bounds.minX - 1000) / stepX) * stepX;
  const gx1 = Math.ceil((track.bounds.maxX + 1000) / stepX) * stepX;
  const gy0 = Math.floor((track.bounds.minY - 1000) / stepY) * stepY;
  const gy1 = Math.ceil((track.bounds.maxY + 1000) / stepY) * stepY;
  ctx.beginPath();
  for (let x = gx0; x <= gx1; x += stepX) { ctx.moveTo(x, gy0); ctx.lineTo(x, gy1); }
  for (let y = gy0; y <= gy1; y += stepY) { ctx.moveTo(gx0, y); ctx.lineTo(gx1, y); }
  ctx.stroke();

  // Start marker
  ctx.beginPath();
  ctx.arc(track.startPose.x, track.startPose.y, 46, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(34, 197, 94, 0.12)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(74, 222, 128, 0.5)';
  ctx.lineWidth = 2.5 / view.scale;
  ctx.stroke();

  // Checkpoints
  const reachedSet = new Set(reachedCheckpoints);
  for (const cp of track.checkpoints) {
    const done = reachedSet.has(cp.id);
    if (checkpointEditMode) {
      ctx.beginPath();
      ctx.arc(cp.x, cp.y, cp.radiusMm, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.28)';
      ctx.lineWidth = 1.5 / view.scale;
      ctx.setLineDash([8, 6]);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.beginPath();
    ctx.arc(cp.x, cp.y, 42, 0, Math.PI * 2);
    ctx.fillStyle = done ? 'rgba(34, 197, 94, 0.22)' : checkpointEditMode ? 'rgba(56, 189, 248, 0.28)' : 'rgba(56, 189, 248, 0.14)';
    ctx.fill();
    ctx.lineWidth = (checkpointEditMode ? 3.5 : 2.5) / view.scale;
    ctx.strokeStyle = done ? '#22c55e' : '#38bdf8';
    ctx.stroke();

    ctx.save();
    ctx.translate(cp.x, cp.y);
    ctx.scale(1, -1);
    ctx.fillStyle = done ? '#86efac' : '#bae6fd';
    ctx.font = 'bold 30px monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(cp.id), 0, 0);
    ctx.restore();
  }

  // Finish zone
  ctx.beginPath();
  ctx.arc(track.finishPos.x, track.finishPos.y, 72, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(250, 204, 21, 0.2)';
  ctx.fill();
  ctx.strokeStyle = '#facc15';
  ctx.lineWidth = 4 / view.scale;
  ctx.stroke();

  // Maze walls
  ctx.lineCap = 'round';
  const wallW = Math.max(track.wallThicknessMm, 3 / view.scale);
  for (const seg of track.segments) {
    ctx.beginPath();
    ctx.moveTo(seg.x1, seg.y1);
    ctx.lineTo(seg.x2, seg.y2);
    ctx.lineWidth = wallW;
    ctx.strokeStyle = seg.reflectivity < 0.5 ? '#a855f7' : '#e2e8f0';
    ctx.stroke();
  }

  // Draft preview line
  if (draftStart && draftEnd) {
    ctx.beginPath();
    ctx.moveTo(draftStart.x, draftStart.y);
    ctx.lineTo(draftEnd.x, draftEnd.y);
    ctx.lineWidth = Math.max(8, 3 / view.scale);
    ctx.strokeStyle = draftIsStart ? '#4ade80' : darkWallBrush ? '#c084fc' : '#38bdf8';
    ctx.setLineDash([12, 8]);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // Robot trail
  if (trail.length > 1) {
    ctx.beginPath();
    ctx.moveTo(trail[0].x, trail[0].y);
    for (let i = 1; i < trail.length; i++) ctx.lineTo(trail[i].x, trail[i].y);
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.55)';
    ctx.lineWidth = Math.max(5, 2 / view.scale);
    ctx.stroke();
  }

  // Sensors (ToF laser, Ultrasonic cone + two-phase echo, IR, plus artifact flash rings)
  const nowMs = stats.simTimeMs;
  for (const sCfg of config.sensors) {
    const s = sensors[sCfg.id];
    if (!s) continue;
    const isValid = s.status === 'VALID';
    const hasArtifact = s.artifact === 'crosstalk' || s.artifact === 'multipath';
    const drawLen = isValid ? s.distMm : s.status === 'OPEN' ? Math.min(460, s.maxRangeMm) : 160;
    const ex = s.hitPoint && isValid && !hasArtifact ? s.hitPoint.x : s.origin.x + Math.cos(s.worldAngleRad) * drawLen;
    const ey = s.hitPoint && isValid && !hasArtifact ? s.hitPoint.y : s.origin.y + Math.sin(s.worldAngleRad) * drawLen;

    if (s.type === 'ultrasonic') {
      const halfFov = ((s.fovDeg * Math.PI) / 180) * 0.5;
      ctx.beginPath();
      ctx.moveTo(s.origin.x, s.origin.y);
      ctx.arc(s.origin.x, s.origin.y, drawLen, s.worldAngleRad - halfFov, s.worldAngleRad + halfFov);
      ctx.closePath();
      ctx.fillStyle = hasArtifact
        ? 'rgba(244, 63, 94, 0.20)'
        : isValid
        ? 'rgba(251, 191, 36, 0.14)'
        : 'rgba(251, 191, 36, 0.06)';
      ctx.fill();
      ctx.strokeStyle = hasArtifact ? 'rgba(244, 63, 94, 0.7)' : 'rgba(251, 191, 36, 0.35)';
      ctx.lineWidth = Math.max(2, 1 / view.scale);
      ctx.stroke();

      const cycleMs = Math.max(450, s.timingBudgetMs * 15);
      const phase = (nowMs % cycleMs) / cycleMs;
      if (phase < 0.5) {
        const frac = phase * 2;
        ctx.beginPath();
        ctx.arc(s.origin.x, s.origin.y, Math.max(10, drawLen * frac), s.worldAngleRad - halfFov, s.worldAngleRad + halfFov);
        ctx.strokeStyle = `rgba(251, 191, 36, ${isValid ? 0.9 : Math.max(0.1, 1 - frac)})`;
        ctx.lineWidth = Math.max(4, 2 / view.scale);
        ctx.stroke();
      } else if (isValid) {
        const frac = (phase - 0.5) * 2;
        ctx.beginPath();
        ctx.arc(s.origin.x, s.origin.y, Math.max(10, drawLen * (1 - frac)), s.worldAngleRad - halfFov, s.worldAngleRad + halfFov);
        ctx.strokeStyle = hasArtifact ? 'rgba(244, 63, 94, 0.95)' : 'rgba(74, 222, 128, 0.92)';
        ctx.lineWidth = Math.max(4, 2 / view.scale);
        ctx.stroke();
      }
    } else {
      if (s.fovDeg > 8) {
        const halfFov = ((s.fovDeg * Math.PI) / 180) * 0.5;
        ctx.beginPath();
        ctx.moveTo(s.origin.x, s.origin.y);
        ctx.arc(s.origin.x, s.origin.y, Math.min(drawLen, 360), s.worldAngleRad - halfFov, s.worldAngleRad + halfFov);
        ctx.closePath();
        ctx.fillStyle = isValid ? 'rgba(34, 211, 238, 0.08)' : 'rgba(248, 113, 113, 0.1)';
        ctx.fill();
      }

      ctx.beginPath();
      ctx.moveTo(s.origin.x, s.origin.y);
      ctx.lineTo(ex, ey);
      ctx.strokeStyle =
        s.status === 'INVALID'
          ? '#f87171'
          : s.type === 'ir'
          ? '#e879f9'
          : isValid
          ? '#22d3ee'
          : 'rgba(34, 211, 238, 0.35)';
      ctx.lineWidth = Math.max(3, 1.8 / view.scale);
      ctx.stroke();

      if (s.hitPoint && isValid) {
        ctx.beginPath();
        ctx.arc(s.hitPoint.x, s.hitPoint.y, Math.max(6, 3.5 / view.scale), 0, Math.PI * 2);
        ctx.fillStyle = s.type === 'ir' ? '#f0abfc' : '#67e8f9';
        ctx.fill();
      }
    }
  }

  // Visible wheels with animated treads + slip highlight
  const wheels = getWorldWheels(dynamics.pose, config.robot);
  const cosT = Math.cos(dynamics.pose.theta);
  const sinT = Math.sin(dynamics.pose.theta);
  const slipping = dynamics.slipRatio > 0.12;
  for (const wh of wheels) {
    ctx.beginPath();
    ctx.moveTo(wh.corners[0].x, wh.corners[0].y);
    for (let i = 1; i < 4; i++) ctx.lineTo(wh.corners[i].x, wh.corners[i].y);
    ctx.closePath();
    ctx.fillStyle = '#0f172a';
    ctx.fill();
    ctx.strokeStyle = slipping ? '#f59e0b' : '#cbd5e1';
    ctx.lineWidth = Math.max(2.5, 1.6 / view.scale);
    ctx.stroke();

    const wAng = wh.side === 'L' ? dynamics.wheelAngleL : dynamics.wheelAngleR;
    const halfLen = config.robot.wheelDiameterMm * 0.45;
    const halfWid = config.robot.wheelWidthMm * 0.42;
    const phase = ((wAng % (Math.PI / 2)) + Math.PI / 2) % (Math.PI / 2);
    const offsetFrac = (phase / (Math.PI / 2)) * 2 - 1;
    for (const shift of [-0.5, 0, 0.5]) {
      let f = offsetFrac + shift;
      if (f > 1) f -= 2;
      if (f < -1) f += 2;
      const dx = f * halfLen;
      const tx = wh.center.x + dx * cosT;
      const ty = wh.center.y + dx * sinT;
      const nx = -sinT * halfWid;
      const ny = cosT * halfWid;
      ctx.beginPath();
      ctx.moveTo(tx - nx, ty - ny);
      ctx.lineTo(tx + nx, ty + ny);
      ctx.strokeStyle = slipping ? '#fbbf24' : '#64748b';
      ctx.lineWidth = Math.max(2, 1.2 / view.scale);
      ctx.stroke();
    }
  }

  // Custom polygon chassis
  const polyWorld = getWorldPolygon(dynamics.pose, config.robot.chassisPolygon);
  const hitFlash = stats.simTimeMs - lastContactFlashMs < 260;
  ctx.beginPath();
  polyWorld.forEach((p, idx) => {
    if (idx === 0) ctx.moveTo(p.x, p.y);
    else ctx.lineTo(p.x, p.y);
  });
  ctx.closePath();
  ctx.fillStyle = hitFlash ? 'rgba(239, 68, 68, 0.78)' : 'rgba(37, 99, 235, 0.80)';
  ctx.fill();
  ctx.strokeStyle = hitFlash ? '#fca5a5' : '#93c5fd';
  ctx.lineWidth = Math.max(3.5, 2 / view.scale);
  ctx.stroke();

  // Drive axle bar
  const axleL = localToWorld(dynamics.pose, config.robot.wheelAxleXMm, config.robot.wheelbaseMm * 0.45);
  const axleR = localToWorld(dynamics.pose, config.robot.wheelAxleXMm, -config.robot.wheelbaseMm * 0.45);
  ctx.beginPath();
  ctx.moveTo(axleL.x, axleL.y);
  ctx.lineTo(axleR.x, axleR.y);
  ctx.strokeStyle = '#f8fafc';
  ctx.lineWidth = Math.max(4, 2 / view.scale);
  ctx.stroke();

  // Swiveling 2WD caster wheel & trailing fork
  if (config.robot.driveType === '2wd') {
    const kingpin = localToWorld(dynamics.pose, config.robot.casterXMm, 0);
    const forkWorldAngle = dynamics.pose.theta + dynamics.casterAngleRad;
    const rollerX = kingpin.x + Math.cos(forkWorldAngle) * 11;
    const rollerY = kingpin.y + Math.sin(forkWorldAngle) * 11;

    ctx.beginPath();
    ctx.moveTo(kingpin.x, kingpin.y);
    ctx.lineTo(rollerX, rollerY);
    ctx.strokeStyle = '#94a3b8';
    ctx.lineWidth = Math.max(3.5, 1.8 / view.scale);
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(kingpin.x, kingpin.y, 4.5, 0, Math.PI * 2);
    ctx.fillStyle = '#e2e8f0';
    ctx.fill();

    ctx.beginPath();
    ctx.arc(rollerX, rollerY, 6.5, 0, Math.PI * 2);
    ctx.fillStyle = '#1e293b';
    ctx.fill();
    ctx.strokeStyle = '#cbd5e1';
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  // Heading arrow
  const nose = localToWorld(dynamics.pose, config.robot.lengthMm * 0.38, 0);
  const axleMid = localToWorld(dynamics.pose, config.robot.wheelAxleXMm, 0);
  ctx.beginPath();
  ctx.moveTo(axleMid.x, axleMid.y);
  ctx.lineTo(nose.x, nose.y);
  ctx.strokeStyle = '#fde047';
  ctx.lineWidth = Math.max(5, 2.2 / view.scale);
  ctx.stroke();

  // Sensor mount dots
  for (const sCfg of config.sensors) {
    const sp = localToWorld(dynamics.pose, sCfg.xMm, sCfg.yMm);
    ctx.beginPath();
    ctx.arc(sp.x, sp.y, 5, 0, Math.PI * 2);
    ctx.fillStyle = sCfg.type === 'ultrasonic' ? '#fbbf24' : sCfg.type === 'ir' ? '#e879f9' : '#22d3ee';
    ctx.fill();
  }

  // Contact normal indicator
  if (dynamics.lastContactPoint && dynamics.lastContactNormal) {
    const cp = dynamics.lastContactPoint;
    const cn = dynamics.lastContactNormal;
    ctx.beginPath();
    ctx.arc(cp.x, cp.y, 9, 0, Math.PI * 2);
    ctx.fillStyle = '#ef4444';
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(cp.x, cp.y);
    ctx.lineTo(cp.x + cn.x * 36, cp.y + cn.y * 36);
    ctx.strokeStyle = '#fca5a5';
    ctx.lineWidth = Math.max(4, 2 / view.scale);
    ctx.stroke();
  }

  ctx.restore();
}