import React, { useEffect, useRef } from 'react';
import { TelemetryRow } from '../sim/engine';
import { SimConfig } from '../sim/types';

interface Props {
  rows: TelemetryRow[];
  config: SimConfig;
}

const SENSOR_PALETTE = ['#22d3ee', '#38bdf8', '#fbbf24', '#4ade80', '#f97316', '#e879f9'];

export const TelemetryCharts: React.FC<Props> = ({ rows, config }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = 384;
    const h = 258;
    const dpr = window.devicePixelRatio || 1;
    if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
      canvas.width = w * dpr;
      canvas.height = h * dpr;
    }

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.fillStyle = '#070b14';
    ctx.fillRect(0, 0, w, h);

    const panels = [
      { y: 6, h: 76, title: 'Sensors (0–400 mm)' },
      { y: 90, h: 76, title: `Motor PWM (-255..+255 | Deadband ±${config.robot.deadbandPwm})` },
      { y: 174, h: 76, title: 'Clearance (mm, red=15mm) & Speed (mm/s)' },
    ];

    const n = rows.length;
    const xAt = (i: number) => 6 + ((w - 12) * i) / Math.max(1, n - 1);

    // Draw panel frames & titles
    for (const p of panels) {
      ctx.fillStyle = '#0c1324';
      ctx.fillRect(4, p.y, w - 8, p.h);
      ctx.strokeStyle = '#1e293b';
      ctx.lineWidth = 1;
      ctx.strokeRect(4, p.y, w - 8, p.h);
      ctx.fillStyle = '#94a3b8';
      ctx.font = '10px monospace';
      ctx.fillText(p.title, 8, p.y + 11);
    }

    if (n < 2) {
      ctx.fillStyle = '#64748b';
      ctx.font = '11px monospace';
      ctx.fillText('Press Run to stream live oscilloscope traces...', 52, 134);
      ctx.restore();
      return;
    }

    // --- Chart 1: Sensors ---
    const p1 = panels[0];
    const y1 = (mm: number) => p1.y + p1.h - 4 - (Math.max(0, Math.min(400, mm)) / 400) * (p1.h - 18);
    // Dashed target side clearance line (~67 mm)
    const targetSide = config.corridorWidthMm * 0.5 - config.robot.widthMm * 0.48;
    ctx.strokeStyle = 'rgba(148,163,184,0.35)';
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(6, y1(targetSide));
    ctx.lineTo(w - 6, y1(targetSide));
    ctx.stroke();
    ctx.setLineDash([]);

    const sIds = config.sensors.slice(0, 6).map((s) => s.id);
    sIds.forEach((id, sIdx) => {
      const col = SENSOR_PALETTE[sIdx % SENSOR_PALETTE.length];
      ctx.strokeStyle = col;
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      let started = false;
      for (let i = 0; i < n; i++) {
        const val = rows[i].sensors[id];
        if (val === undefined || val < 0) {
          started = false;
          continue;
        }
        const px = xAt(i);
        const py = y1(val);
        if (!started) {
          ctx.moveTo(px, py);
          started = true;
        } else {
          ctx.lineTo(px, py);
        }
      }
      ctx.stroke();
      ctx.fillStyle = col;
      ctx.font = '9px monospace';
      ctx.fillText(id, w - 12 - (sIds.length - sIdx) * 24, p1.y + 11);
    });

    // --- Chart 2: PWM L / R + Deadband Shaded Region ---
    const p2 = panels[1];
    const y2 = (pwm: number) => p2.y + p2.h - 4 - ((Math.max(-255, Math.min(255, pwm)) + 255) / 510) * (p2.h - 18);
    const dbTop = y2(config.robot.deadbandPwm);
    const dbBot = y2(-config.robot.deadbandPwm);
    ctx.fillStyle = 'rgba(239, 68, 68, 0.12)';
    ctx.fillRect(5, dbTop, w - 10, dbBot - dbTop);

    ctx.strokeStyle = 'rgba(148,163,184,0.28)';
    ctx.beginPath();
    ctx.moveTo(6, y2(0));
    ctx.lineTo(w - 6, y2(0));
    ctx.stroke();

    const drawLine = (getter: (r: TelemetryRow) => number, yFn: (v: number) => number, color: string) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      for (let i = 0; i < n; i++) {
        const px = xAt(i);
        const py = yFn(getter(rows[i]));
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();
    };

    drawLine((r) => r.pwmL, y2, '#60a5fa');
    drawLine((r) => r.pwmR, y2, '#f472b6');
    ctx.font = '9px monospace';
    ctx.fillStyle = '#60a5fa';
    ctx.fillText('L', w - 34, p2.y + 11);
    ctx.fillStyle = '#f472b6';
    ctx.fillText('R', w - 18, p2.y + 11);

    // --- Chart 3: Wall Clearance (0..100mm) & Speed (0..600mm/s) ---
    const p3 = panels[2];
    const y3Clear = (mm: number) => p3.y + p3.h - 4 - (Math.max(0, Math.min(100, mm)) / 100) * (p3.h - 18);
    const y3Speed = (v: number) => p3.y + p3.h - 4 - (Math.max(0, Math.min(600, Math.abs(v))) / 600) * (p3.h - 18);

    // 15 mm safety danger line
    ctx.strokeStyle = 'rgba(239, 68, 68, 0.7)';
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(6, y3Clear(15));
    ctx.lineTo(w - 6, y3Clear(15));
    ctx.stroke();
    ctx.setLineDash([]);

    drawLine((r) => r.vMmS, y3Speed, '#facc15');
    drawLine((r) => r.clearanceMm, y3Clear, '#4ade80');
    ctx.font = '9px monospace';
    ctx.fillStyle = '#4ade80';
    ctx.fillText('Clr', w - 62, p3.y + 11);
    ctx.fillStyle = '#facc15';
    ctx.fillText('Spd', w - 32, p3.y + 11);

    ctx.restore();
  }, [rows, config]);

  return (
    <div className="scope-box">
      <canvas ref={canvasRef} style={{ width: '100%', height: 258, display: 'block', borderRadius: 6 }} />
    </div>
  );
};