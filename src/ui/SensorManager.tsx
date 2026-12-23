import React, { useRef, useState } from 'react';
import {
  RigPreset,
  SENSOR_TYPE_DEFAULTS,
  SensorConfig,
  SensorType,
  SimConfig,
  Vec2,
  computePolygonBounds,
  createRigSensors,
  makeSensor,
  sanitizeSensorId,
} from '../sim/types';

interface Props {
  config: SimConfig;
  onChange: (next: SimConfig) => void;
}

type DragState =
  | { kind: 'move'; index: number }
  | { kind: 'aim'; index: number }
  | null;

const SVG_SIZE = 280;
const HALF = SVG_SIZE / 2;
const PX_PER_MM = 1.25;

export const SensorManager: React.FC<Props> = ({ config, onChange }) => {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [selectedIdx, setSelectedIdx] = useState<number>(0);
  const [drag, setDrag] = useState<DragState>(null);

  const { robot, sensors } = config;
  const poly = robot.chassisPolygon;
  const bounds = computePolygonBounds(poly);
  const safeSelectedIdx = Math.min(selectedIdx, Math.max(0, sensors.length - 1));

  // Robot local (+x forward = UP, +y left = LEFT) -> SVG (sx, sy)
  const toSvg = (lx: number, ly: number) => ({
    sx: HALF - ly * PX_PER_MM,
    sy: HALF - lx * PX_PER_MM,
  });

  const clientToLocal = (clientX: number, clientY: number): Vec2 => {
    const svg = svgRef.current;
    if (!svg) return { x: 0, y: 0 };
    const rect = svg.getBoundingClientRect();
    const sx = ((clientX - rect.left) / rect.width) * SVG_SIZE;
    const sy = ((clientY - rect.top) / rect.height) * SVG_SIZE;
    return {
      x: (HALF - sy) / PX_PER_MM,
      y: (HALF - sx) / PX_PER_MM,
    };
  };

  const updateSensor = (idx: number, patch: Partial<SensorConfig>) => {
    const nextSensors = config.sensors.map((s, i) => (i === idx ? { ...s, ...patch } : s));
    onChange({ ...config, sensors: nextSensors });
  };

  const changeType = (idx: number, type: SensorType) => {
    const defaults = SENSOR_TYPE_DEFAULTS[type];
    updateSensor(idx, { type, ...defaults });
  };

  const addSensor = (type: SensorType) => {
    if (config.sensors.length >= 12) return;
    const id = `S${config.sensors.length + 1}`;
    const s = makeSensor(id, type, Math.round(bounds.maxX - 4), 0, 0);
    setSelectedIdx(config.sensors.length);
    onChange({ ...config, sensors: [...config.sensors, s] });
  };

  const removeSensor = (idx: number) => {
    if (config.sensors.length <= 1) return;
    const next = config.sensors.filter((_, i) => i !== idx);
    setSelectedIdx((cur) => Math.max(0, Math.min(cur, next.length - 1)));
    onChange({ ...config, sensors: next });
  };

  const applyRig = (preset: RigPreset) => {
    setSelectedIdx(0);
    onChange({ ...config, sensors: createRigSensors(preset) });
  };

  const startDrag = (e: React.PointerEvent, state: NonNullable<DragState>) => {
    e.stopPropagation();
    setSelectedIdx(state.index);
    setDrag(state);
    try {
      svgRef.current?.setPointerCapture(e.pointerId);
    } catch {
      // Ignore if pointer capture is unavailable
    }
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!drag) return;
    const s = sensors[drag.index];
    if (!s) return;
    const pt = clientToLocal(e.clientX, e.clientY);

    if (drag.kind === 'move') {
      const snap = (v: number) => Math.round(v / 2) * 2;
      const nx = Math.max(bounds.minX - 15, Math.min(bounds.maxX + 15, snap(pt.x)));
      const ny = Math.max(bounds.minY - 15, Math.min(bounds.maxY + 15, snap(pt.y)));
      if (nx === s.xMm && ny === s.yMm) return;
      updateSensor(drag.index, { xMm: nx, yMm: ny });
    } else if (drag.kind === 'aim') {
      const dx = pt.x - s.xMm;
      const dy = pt.y - s.yMm;
      if (Math.hypot(dx, dy) < 4) return;
      const rawDeg = (Math.atan2(dy, dx) * 180) / Math.PI;
      const stepDeg = e.shiftKey ? 1 : 5;
      let snapped = Math.round(rawDeg / stepDeg) * stepDeg;
      if (snapped > 180) snapped -= 360;
      if (snapped < -180) snapped += 360;
      if (snapped === s.angleDeg) return;
      updateSensor(drag.index, { angleDeg: snapped });
    }
  };

  const endDrag = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!drag) return;
    setDrag(null);
    try {
      if (svgRef.current?.hasPointerCapture(e.pointerId)) {
        svgRef.current.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore release errors
    }
  };

  const polyPointsAttr = poly
    .map((p) => {
      const { sx, sy } = toSvg(p.x, p.y);
      return `${sx},${sy}`;
    })
    .join(' ');

  const wheelDefs =
    robot.driveType === '4wd'
      ? [
          { cx: robot.wheelAxleXMm + robot.axleHalfSpanMm, cy: robot.wheelbaseMm / 2 },
          { cx: robot.wheelAxleXMm + robot.axleHalfSpanMm, cy: -robot.wheelbaseMm / 2 },
          { cx: robot.wheelAxleXMm - robot.axleHalfSpanMm, cy: robot.wheelbaseMm / 2 },
          { cx: robot.wheelAxleXMm - robot.axleHalfSpanMm, cy: -robot.wheelbaseMm / 2 },
        ]
      : [
          { cx: robot.wheelAxleXMm, cy: robot.wheelbaseMm / 2 },
          { cx: robot.wheelAxleXMm, cy: -robot.wheelbaseMm / 2 },
        ];

  const activeSensor = sensors[safeSelectedIdx];

  return (
    <div className="panel">
      <div className="row-between">
        <h4 style={{ margin: 0 }}>Drag &amp; Drop Sensor Placement</h4>
        {activeSensor && (
          <span className="pill valid">
            {activeSensor.id}: ({Math.round(activeSensor.xMm)}, {Math.round(activeSensor.yMm)}) mm · {Math.round(activeSensor.angleDeg)}°
          </span>
        )}
      </div>

      <div className="builder-wrap" style={{ marginTop: 6 }}>
        <svg
          ref={svgRef}
          viewBox={`0 0 ${SVG_SIZE} ${SVG_SIZE}`}
          className="builder-svg"
          onPointerMove={handlePointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
        >
          {/* 150x150 mm envelope */}
          <rect
            x={HALF - 75 * PX_PER_MM}
            y={HALF - 75 * PX_PER_MM}
            width={150 * PX_PER_MM}
            height={150 * PX_PER_MM}
            fill="none"
            stroke="rgba(250, 204, 21, 0.28)"
            strokeDasharray="4 4"
          />

          {/* Crosshairs & FRONT */}
          <line x1={HALF} y1={10} x2={HALF} y2={SVG_SIZE - 10} stroke="rgba(148,163,184,0.16)" />
          <line x1={10} y1={HALF} x2={SVG_SIZE - 10} y2={HALF} stroke="rgba(148,163,184,0.16)" />
          <text x={HALF} y={14} textAnchor="middle" fill="#94a3b8" fontSize="10" fontFamily="monospace">
            FRONT (+X)
          </text>

          {/* Wheels context */}
          {wheelDefs.map((w, idx) => {
            const p = toSvg(w.cx, w.cy);
            const ww = robot.wheelWidthMm * PX_PER_MM;
            const wl = robot.wheelDiameterMm * PX_PER_MM;
            return (
              <rect
                key={idx}
                x={p.sx - ww / 2}
                y={p.sy - wl / 2}
                width={ww}
                height={wl}
                rx={3}
                fill="#1e293b"
                stroke="#64748b"
                strokeWidth={1.2}
              />
            );
          })}

          {/* Chassis polygon context */}
          <polygon points={polyPointsAttr} fill="rgba(37,99,235,0.34)" stroke="#60a5fa" strokeWidth={1.8} />

          {/* 2WD Caster context */}
          {robot.driveType === '2wd' && (() => {
            const cP = toSvg(robot.casterXMm, 0);
            return <circle cx={cP.sx} cy={cP.sy} r={4.5} fill="#64748b" stroke="#0f172a" strokeWidth={1.2} />;
          })()}

          {/* Sensor beam previews + draggable mount & aim handles */}
          {sensors.map((s, idx) => {
            const isSel = idx === safeSelectedIdx;
            const o = toSvg(s.xMm, s.yMm);
            const rad = (s.angleDeg * Math.PI) / 180;
            const aimLenMm = 34;
            const coneLenMm = 48;
            const tip = toSvg(s.xMm + Math.cos(rad) * aimLenMm, s.yMm + Math.sin(rad) * aimLenMm);
            const col = s.type === 'ultrasonic' ? '#fbbf24' : s.type === 'ir' ? '#e879f9' : '#22d3ee';
            const fillCol =
              s.type === 'ultrasonic'
                ? 'rgba(251, 191, 36, 0.20)'
                : s.type === 'ir'
                ? 'rgba(232, 121, 249, 0.16)'
                : 'rgba(34, 211, 238, 0.16)';

            let conePath: string | null = null;
            if (s.type === 'ultrasonic' || s.fovDeg > 8) {
              const halfFov = ((s.fovDeg * Math.PI) / 180) * 0.5;
              const p1 = toSvg(s.xMm + Math.cos(rad - halfFov) * coneLenMm, s.yMm + Math.sin(rad - halfFov) * coneLenMm);
              const p2 = toSvg(s.xMm + Math.cos(rad + halfFov) * coneLenMm, s.yMm + Math.sin(rad + halfFov) * coneLenMm);
              const rPx = coneLenMm * PX_PER_MM;
              conePath = `M ${o.sx} ${o.sy} L ${p1.sx} ${p1.sy} A ${rPx} ${rPx} 0 0 0 ${p2.sx} ${p2.sy} Z`;
            }

            return (
              <g key={`drag-s-${s.id}-${idx}`}>
                {conePath && <path d={conePath} fill={fillCol} stroke={col} strokeOpacity={0.35} strokeWidth={1} />}

                {/* Center beam / aim vector */}
                <line
                  x1={o.sx}
                  y1={o.sy}
                  x2={tip.sx}
                  y2={tip.sy}
                  stroke={col}
                  strokeWidth={isSel ? 2.4 : 1.7}
                  strokeDasharray={s.type === 'ultrasonic' ? '3 2' : undefined}
                />

                {/* Aim rotation handle for selected sensor */}
                {isSel && (
                  <circle
                    cx={tip.sx}
                    cy={tip.sy}
                    r={5}
                    fill="#f8fafc"
                    stroke={col}
                    strokeWidth={2}
                    style={{ cursor: 'grab' }}
                    onPointerDown={(e) => startDrag(e, { kind: 'aim', index: idx })}
                  >
                    <title>Drag to rotate {s.id} angle (hold Shift for 1° steps)</title>
                  </circle>
                )}

                {/* Draggable sensor mount dot */}
                <circle
                  cx={o.sx}
                  cy={o.sy}
                  r={isSel ? 6.5 : 5}
                  fill={col}
                  stroke={isSel ? '#ffffff' : '#0f172a'}
                  strokeWidth={isSel ? 2 : 1.5}
                  style={{ cursor: 'move' }}
                  onPointerDown={(e) => startDrag(e, { kind: 'move', index: idx })}
                >
                  <title>Drag to move {s.id} ({s.type})</title>
                </circle>

                <text
                  x={o.sx + 8}
                  y={o.sy - 6}
                  fill={isSel ? '#f8fafc' : col}
                  fontSize="9.5"
                  fontWeight="bold"
                  fontFamily="monospace"
                  style={{ pointerEvents: 'none' }}
                >
                  {s.id}
                </text>
              </g>
            );
          })}
        </svg>
        <div className="hint" style={{ textAlign: 'center', marginTop: 4 }}>
          Drag colored sensor dots to move X/Y · Drag white tip ring to rotate angle (Shift = 1°).
        </div>
      </div>

      <h4>Quick Sensor Rig Presets</h4>
      <div className="btn-row">
        <button className="btn sm" onClick={() => applyRig('tof5')}>5-ToF Laser</button>
        <button className="btn sm" onClick={() => applyRig('ultrasonic3')}>3-Ultrasonic</button>
        <button className="btn sm" onClick={() => applyRig('mixed5')}>1 US + 4 ToF</button>
      </div>

      <div className="row-between" style={{ marginTop: 10 }}>
        <label className="check-label">
          <input
            type="checkbox"
            checked={config.sensorInterleaved}
            onChange={(e) => onChange({ ...config, sensorInterleaved: e.target.checked })}
          />
          Interleaved Schedule (F 2x rate)
        </label>
      </div>

      <div className="btn-row" style={{ marginTop: 6 }}>
        <label className="check-label" title="Simulate overlapping acoustic echo contamination when ultrasonic sensors fire together">
          <input
            type="checkbox"
            checked={config.ultrasonicCrosstalk}
            onChange={(e) => onChange({ ...config, ultrasonicCrosstalk: e.target.checked })}
          />
          Ultrasonic Cross-talk
        </label>
        <label className="check-label" title="Simulate double-bounce delayed echoes in concave corners">
          <input
            type="checkbox"
            checked={config.ultrasonicMultipath}
            onChange={(e) => onChange({ ...config, ultrasonicMultipath: e.target.checked })}
          />
          Corner Multipath
        </label>
      </div>
      <div className="hint" style={{ marginTop: 4 }}>Note: Noise, dropout, crosstalk, and multipath are approximate heuristic models until calibrated against your physical sensors.</div>

      <div className="row-between" style={{ marginTop: 6 }}>
        <span className="hint">Add sensor:</span>
        <div className="btn-row">
          <button className="btn sm primary" onClick={() => addSensor('tof')} disabled={config.sensors.length >= 12}>+ ToF</button>
          <button className="btn sm primary" onClick={() => addSensor('ultrasonic')} disabled={config.sensors.length >= 12}>+ Ultrasonic</button>
          <button className="btn sm" onClick={() => addSensor('ir')} disabled={config.sensors.length >= 12}>+ IR</button>
        </div>
      </div>

      <h4>Active Sensors ({config.sensors.length} / 12)</h4>
      <div className="sensor-list">
        {config.sensors.map((s, idx) => (
          <div
            key={`${s.id}-${idx}`}
            className={`sensor-card ${idx === safeSelectedIdx ? 'selected' : ''}`}
            onClick={() => setSelectedIdx(idx)}
          >
            <div className="sensor-card-head">
              <input
                className="id-input"
                aria-label="Sensor ID"
                value={s.id}
                onChange={(e) => updateSensor(idx, { id: sanitizeSensorId(e.target.value, s.id) })}
                title="Sensor ID used in sensors['ID']"
              />
              <select
                className="select sm"
                aria-label="Sensor Type"
                value={s.type}
                onChange={(e) => changeType(idx, e.target.value as SensorType)}
              >
                <option value="tof">ToF Laser (Point-to-Point)</option>
                <option value="ultrasonic">Ultrasonic (Wide Cone)</option>
                <option value="ir">IR Proximity</option>
              </select>
              <button
                className="btn sm danger"
                onClick={(e) => { e.stopPropagation(); removeSensor(idx); }}
                disabled={config.sensors.length <= 1}
                title="Remove sensor"
              >
                ×
              </button>
            </div>

            <div className="sensor-fields">
              <label>
                X (mm)
                <input type="number" value={Math.round(s.xMm)} onChange={(e) => updateSensor(idx, { xMm: Number(e.target.value) })} />
              </label>
              <label>
                Y (mm)
                <input type="number" value={Math.round(s.yMm)} onChange={(e) => updateSensor(idx, { yMm: Number(e.target.value) })} />
              </label>
              <label>
                Angle (°)
                <input type="number" value={Math.round(s.angleDeg)} onChange={(e) => updateSensor(idx, { angleDeg: Number(e.target.value) })} />
              </label>
              <label>
                FOV (°)
                <input type="number" value={s.fovDeg} onChange={(e) => updateSensor(idx, { fovDeg: Number(e.target.value) })} />
              </label>
              <label>
                Rays
                <input type="number" step={2} min={1} max={11} value={s.coneRays} onChange={(e) => updateSensor(idx, { coneRays: Number(e.target.value) })} />
              </label>
              <label>
                Max (mm)
                <input type="number" step={100} value={s.maxRangeMm} onChange={(e) => updateSensor(idx, { maxRangeMm: Number(e.target.value) })} />
              </label>
              <label>
                Noise σ
                <input type="number" step={0.5} value={s.noiseMm} onChange={(e) => updateSensor(idx, { noiseMm: Number(e.target.value) })} />
              </label>
              <label>
                Rate (ms)
                <input type="number" value={s.timingBudgetMs} onChange={(e) => updateSensor(idx, { timingBudgetMs: Number(e.target.value) })} />
              </label>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};