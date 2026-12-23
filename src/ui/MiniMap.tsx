import React, { useEffect, useRef } from 'react';
import { SimSnapshot } from '../sim/engine';
import { SimConfig } from '../sim/types';

interface Props {
  snapshot: SimSnapshot;
  config: SimConfig;
}

export const MiniMap: React.FC<Props> = ({ snapshot, config }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = 220;
    const h = 190;
    const dpr = window.devicePixelRatio || 1;
    if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
      canvas.width = w * dpr;
      canvas.height = h * dpr;
    }

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.fillStyle = '#070b14';
    ctx.fillRect(0, 0, w, h);

    const cx = w * 0.5;
    const cy = h * 0.54;
    const scale = 0.28; // mm -> px (shows ~350 mm radius around robot)

    // Range rings (100, 200, 300 mm)
    ctx.strokeStyle = 'rgba(148,163,184,0.16)';
    ctx.lineWidth = 1;
    for (const rMm of [100, 200, 300]) {
      ctx.beginPath();
      ctx.arc(cx, cy, rMm * scale, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Robot-local transform: +x forward = UP, +y left = LEFT
    const toPx = (lx: number, ly: number) => ({
      px: cx - ly * scale,
      py: cy - lx * scale,
    });

    const nowMs = snapshot.stats.simTimeMs;

    // Draw each sensor beam (ToF crisp laser vs Ultrasonic two-phase outgoing + echo ping)
    for (const sCfg of config.sensors) {
      const r = snapshot.sensors[sCfg.id];
      if (!r) continue;
      const o = toPx(sCfg.xMm, sCfg.yMm);
      const rad = (sCfg.angleDeg * Math.PI) / 180;
      const hasHit = r.status === 'VALID';
      const drawDist = Math.min(340, hasHit ? r.distMm : sCfg.maxRangeMm);
      const tip = toPx(sCfg.xMm + Math.cos(rad) * drawDist, sCfg.yMm + Math.sin(rad) * drawDist);

      if (r.type === 'ultrasonic') {
        // Wide acoustic fan
        const halfFov = ((r.fovDeg * Math.PI) / 180) * 0.5;
        // Convert robot-local angle to canvas angle (+x up => -PI/2, +y left => -PI)
        const canvasAng = -Math.PI / 2 - rad;
        ctx.beginPath();
        ctx.moveTo(o.px, o.py);
        ctx.arc(o.px, o.py, drawDist * scale, canvasAng - halfFov, canvasAng + halfFov);
        ctx.closePath();
        ctx.fillStyle = hasHit ? 'rgba(251, 191, 36, 0.12)' : 'rgba(251, 191, 36, 0.05)';
        ctx.fill();

        // Two-phase ping cycle (0..0.5 outgoing amber pulse; 0.5..1.0 green return echo)
        const cycleMs = Math.max(400, r.timingBudgetMs * 16);
        const phase = ((nowMs % cycleMs) / cycleMs);
        if (phase < 0.5) {
          const frac = phase * 2;
          const arcR = Math.max(4, drawDist * scale * frac);
          ctx.beginPath();
          ctx.arc(o.px, o.py, arcR, canvasAng - halfFov, canvasAng + halfFov);
          ctx.strokeStyle = `rgba(251, 191, 36, ${hasHit ? 0.9 : Math.max(0.1, 1 - frac)})`;
          ctx.lineWidth = 2;
          ctx.stroke();
        } else if (hasHit) {
          const frac = (phase - 0.5) * 2;
          const arcR = Math.max(4, drawDist * scale * (1 - frac));
          ctx.beginPath();
          ctx.arc(o.px, o.py, arcR, canvasAng - halfFov, canvasAng + halfFov);
          ctx.strokeStyle = 'rgba(74, 222, 128, 0.95)';
          ctx.lineWidth = 2;
          ctx.stroke();
          // Arrival flash when echo returns to sensor
          if (frac > 0.85) {
            ctx.beginPath();
            ctx.arc(o.px, o.py, 6, 0, Math.PI * 2);
            ctx.fillStyle = 'rgba(134, 239, 172, 0.9)';
            ctx.fill();
          }
        }
      } else {
        // Point-to-point ToF laser or IR beam
        ctx.beginPath();
        ctx.moveTo(o.px, o.py);
        ctx.lineTo(tip.px, tip.py);
        ctx.strokeStyle =
          r.status === 'INVALID'
            ? '#f87171'
            : r.type === 'ir'
            ? '#e879f9'
            : hasHit
            ? '#22d3ee'
            : 'rgba(34, 211, 238, 0.35)';
        ctx.lineWidth = 1.8;
        ctx.stroke();

        if (hasHit) {
          ctx.beginPath();
          ctx.arc(tip.px, tip.py, 3.2, 0, Math.PI * 2);
          ctx.fillStyle = r.type === 'ir' ? '#f0abfc' : '#67e8f9';
          ctx.fill();
        }
      }
    }

    // Robot polygon in mini-map
    const poly = config.robot.chassisPolygon;
    ctx.beginPath();
    poly.forEach((p, idx) => {
      const pt = toPx(p.x, p.y);
      if (idx === 0) ctx.moveTo(pt.px, pt.py);
      else ctx.lineTo(pt.px, pt.py);
    });
    ctx.closePath();
    ctx.fillStyle = 'rgba(37, 99, 235, 0.78)';
    ctx.fill();
    ctx.strokeStyle = '#93c5fd';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.restore();
  }, [snapshot, config]);

  const danger = Number.isFinite(snapshot.stats.minClearanceMm) && snapshot.stats.minClearanceMm < 20;

  return (
    <div className={`minimap-box ${danger ? 'danger' : ''}`}>
      <div className="row-between" style={{ marginBottom: 4 }}>
        <span className="hint">Radar & Echo Monitor</span>
        <span className={danger ? 'pill invalid' : 'pill valid'}>
          {danger ? 'LOW CLEARANCE' : 'CLEAR'}
        </span>
      </div>
      <canvas ref={canvasRef} style={{ width: 220, height: 190, display: 'block', borderRadius: 6 }} />
    </div>
  );
};