import React, { useRef, useState } from 'react';
import {
  BoardPreset,
  ChassisPreset,
  DRIVER_PRESETS,
  DriverPreset,
  DriveType,
  FLOOR_PRESETS,
  FloorPreset,
  MOTOR_PRESETS,
  MotorPreset,
  SimConfig,
  Vec2,
  computePolygonBounds,
  makePresetPolygon,
} from '../sim/types';

interface Props {
  config: SimConfig;
  onChange: (next: SimConfig) => void;
}

type DragTarget =
  | { kind: 'vertex'; index: number }
  | { kind: 'sensor'; index: number }
  | { kind: 'axle' }
  | { kind: 'caster' }
  | null;

const SVG_SIZE = 280;
const HALF = SVG_SIZE / 2;
const PX_PER_MM = 1.25;

export const ChassisBuilder: React.FC<Props> = ({ config, onChange }) => {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [drag, setDrag] = useState<DragTarget>(null);
  const [selectedVertex, setSelectedVertex] = useState<number | null>(null);

  const { robot, sensors } = config;
  const poly = robot.chassisPolygon;
  const bounds = computePolygonBounds(poly);

  const toSvg = (lx: number, ly: number) => ({
    sx: HALF - ly * PX_PER_MM,
    sy: HALF - lx * PX_PER_MM,
  });

  const fromClient = (clientX: number, clientY: number): Vec2 => {
    const svg = svgRef.current;
    if (!svg) return { x: 0, y: 0 };
    const rect = svg.getBoundingClientRect();
    const sx = ((clientX - rect.left) / rect.width) * SVG_SIZE;
    const sy = ((clientY - rect.top) / rect.height) * SVG_SIZE;
    const snap = (v: number) => Math.round(v / 2) * 2;
    return {
      x: snap((HALF - sy) / PX_PER_MM),
      y: snap((HALF - sx) / PX_PER_MM),
    };
  };

  const updateRobot = (patch: Partial<SimConfig['robot']>) => {
    onChange({ ...config, robot: { ...robot, ...patch } });
  };

  const applyPolygonPreset = (preset: ChassisPreset) => {
    const nextPoly = makePresetPolygon(preset, robot.lengthMm, robot.widthMm);
    setSelectedVertex(null);
    updateRobot({ chassisPolygon: nextPoly });
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!drag) return;
    const pt = fromClient(e.clientX, e.clientY);
    if (drag.kind === 'vertex') {
      const nextPoly = poly.map((p, i) =>
        i === drag.index
          ? { x: Math.max(-100, Math.min(100, pt.x)), y: Math.max(-100, Math.min(100, pt.y)) }
          : p
      );
      updateRobot({ chassisPolygon: nextPoly });
    } else if (drag.kind === 'sensor') {
      const nextSensors = sensors.map((s, i) =>
        i === drag.index
          ? { ...s, xMm: Math.max(-100, Math.min(100, pt.x)), yMm: Math.max(-100, Math.min(100, pt.y)) }
          : s
      );
      onChange({ ...config, sensors: nextSensors });
    } else if (drag.kind === 'axle') {
      updateRobot({ wheelAxleXMm: Math.max(bounds.minX + 8, Math.min(bounds.maxX - 8, pt.x)) });
    } else if (drag.kind === 'caster') {
      updateRobot({ casterXMm: Math.max(bounds.minX + 10, Math.min(bounds.maxX - 10, pt.x)) });
    }
  };

  const insertVertexAfter = (idx: number) => {
    if (poly.length >= 18) return;
    const a = poly[idx];
    const b = poly[(idx + 1) % poly.length];
    const mid = { x: Math.round((a.x + b.x) / 2), y: Math.round((a.y + b.y) / 2) };
    const next = [...poly.slice(0, idx + 1), mid, ...poly.slice(idx + 1)];
    setSelectedVertex(idx + 1);
    updateRobot({ chassisPolygon: next });
  };

  const deleteSelectedVertex = () => {
    if (selectedVertex === null || poly.length <= 3) return;
    const next = poly.filter((_, i) => i !== selectedVertex);
    setSelectedVertex(null);
    updateRobot({ chassisPolygon: next });
  };

  const handleMotorPreset = (preset: MotorPreset) => {
    if (preset === 'custom') {
      updateRobot({ motorPreset: 'custom' });
    } else {
      const m = MOTOR_PRESETS[preset];
      updateRobot({ motorPreset: preset, loadedRpmAt6V: m.rpmAt6V, motorStallTorqueNm: m.stallTorqueNm });
    }
  };

  const handleDriverPreset = (preset: DriverPreset) => {
    if (preset === 'custom') {
      updateRobot({ driverPreset: 'custom' });
    } else {
      const d = DRIVER_PRESETS[preset];
      updateRobot({ driverPreset: preset, driverDropV: d.dropV, deadbandPwm: d.deadbandPwm });
    }
  };

  const handleFloorPreset = (preset: FloorPreset) => {
    if (preset === 'custom') {
      updateRobot({ floorPreset: 'custom' });
    } else {
      updateRobot({ floorPreset: preset, floorFriction: FLOOR_PRESETS[preset].mu });
    }
  };

  const polyPointsAttr = poly.map((p) => {
    const { sx, sy } = toSvg(p.x, p.y);
    return `${sx},${sy}`;
  }).join(' ');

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

  const exceeds150 = robot.lengthMm > 150 || robot.widthMm > 150;

  return (
    <div className="panel">
      <div className="row-between">
        <h4 style={{ margin: 0 }}>Polygon Chassis &amp; Placement</h4>
        <span className={exceeds150 ? 'pill invalid' : 'pill valid'}>
          {Math.round(robot.lengthMm)}×{Math.round(robot.widthMm)} mm {exceeds150 ? '(>150!)' : '(OK)'}
        </span>
      </div>

      <div className="btn-row" style={{ margin: '6px 0' }}>
        <button className="btn sm" onClick={() => applyPolygonPreset('chamfered')}>Chamfered</button>
        <button className="btn sm" onClick={() => applyPolygonPreset('rect')}>Rect</button>
        <button className="btn sm" onClick={() => applyPolygonPreset('hex')}>Hex</button>
        <button className="btn sm" onClick={() => applyPolygonPreset('circle')}>Round</button>
        <button
          className="btn sm danger"
          onClick={deleteSelectedVertex}
          disabled={selectedVertex === null || poly.length <= 3}
        >
          Del Pt
        </button>
      </div>

      <div className="builder-wrap">
        <svg
          ref={svgRef}
          viewBox={`0 0 ${SVG_SIZE} ${SVG_SIZE}`}
          className="builder-svg"
          onPointerMove={handlePointerMove}
          onPointerUp={() => setDrag(null)}
          onPointerLeave={() => setDrag(null)}
        >
          <rect
            x={HALF - 75 * PX_PER_MM}
            y={HALF - 75 * PX_PER_MM}
            width={150 * PX_PER_MM}
            height={150 * PX_PER_MM}
            fill="none"
            stroke="rgba(250, 204, 21, 0.35)"
            strokeDasharray="4 4"
          />
          <text x={HALF - 72 * PX_PER_MM} y={HALF - 78 * PX_PER_MM} fill="#facc15" fontSize="9" fontFamily="monospace">
            150×150mm limit
          </text>

          <line x1={HALF} y1={10} x2={HALF} y2={SVG_SIZE - 10} stroke="rgba(148,163,184,0.18)" />
          <line x1={10} y1={HALF} x2={SVG_SIZE - 10} y2={HALF} stroke="rgba(148,163,184,0.18)" />
          <text x={HALF} y={14} textAnchor="middle" fill="#94a3b8" fontSize="10" fontFamily="monospace">FRONT (+X)</text>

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
                stroke="#cbd5e1"
                strokeWidth={1.5}
              />
            );
          })}

          <polygon points={polyPointsAttr} fill="rgba(37,99,235,0.45)" stroke="#60a5fa" strokeWidth={2} />

          {(() => {
            const leftP = toSvg(robot.wheelAxleXMm, robot.wheelbaseMm / 2);
            const rightP = toSvg(robot.wheelAxleXMm, -robot.wheelbaseMm / 2);
            const midP = toSvg(robot.wheelAxleXMm, 0);
            return (
              <g>
                <line x1={leftP.sx} y1={leftP.sy} x2={rightP.sx} y2={rightP.sy} stroke="#f8fafc" strokeWidth={2} strokeDasharray="3 2" />
                <circle
                  cx={midP.sx}
                  cy={midP.sy}
                  r={6}
                  fill="#facc15"
                  stroke="#0f172a"
                  strokeWidth={1.5}
                  style={{ cursor: 'ns-resize' }}
                  onPointerDown={(e) => { e.stopPropagation(); setDrag({ kind: 'axle' }); }}
                >
                  <title>Drag to move drive axle forward/back</title>
                </circle>
              </g>
            );
          })()}

          {robot.driveType === '2wd' && (() => {
            const cP = toSvg(robot.casterXMm, 0);
            return (
              <circle
                cx={cP.sx}
                cy={cP.sy}
                r={5.5}
                fill="#94a3b8"
                stroke="#0f172a"
                strokeWidth={1.5}
                style={{ cursor: 'ns-resize' }}
                onPointerDown={(e) => { e.stopPropagation(); setDrag({ kind: 'caster' }); }}
              >
                <title>Drag to move caster wheel</title>
              </circle>
            );
          })()}

          {poly.map((p, i) => {
            const next = poly[(i + 1) % poly.length];
            const mid = toSvg((p.x + next.x) / 2, (p.y + next.y) / 2);
            return (
              <circle
                key={`mid-${i}`}
                cx={mid.sx}
                cy={mid.sy}
                r={3.5}
                fill="#0f172a"
                stroke="#64748b"
                style={{ cursor: 'pointer' }}
                onClick={(e) => { e.stopPropagation(); insertVertexAfter(i); }}
              >
                <title>Click to add polygon vertex</title>
              </circle>
            );
          })}

          {poly.map((p, i) => {
            const { sx, sy } = toSvg(p.x, p.y);
            const isSel = selectedVertex === i;
            return (
              <circle
                key={`v-${i}`}
                cx={sx}
                cy={sy}
                r={isSel ? 6 : 4.5}
                fill={isSel ? '#f43f5e' : '#38bdf8'}
                stroke="#0f172a"
                strokeWidth={1.5}
                style={{ cursor: 'grab' }}
                onPointerDown={(e) => {
                  e.stopPropagation();
                  setSelectedVertex(i);
                  setDrag({ kind: 'vertex', index: i });
                }}
              />
            );
          })}

          {sensors.map((s, i) => {
            const o = toSvg(s.xMm, s.yMm);
            const rad = (s.angleDeg * Math.PI) / 180;
            const tip = toSvg(s.xMm + Math.cos(rad) * 26, s.yMm + Math.sin(rad) * 26);
            const col = s.type === 'ultrasonic' ? '#fbbf24' : s.type === 'ir' ? '#e879f9' : '#22d3ee';
            return (
              <g key={`s-${s.id}-${i}`}>
                <line x1={o.sx} y1={o.sy} x2={tip.sx} y2={tip.sy} stroke={col} strokeWidth={2} />
                <circle
                  cx={o.sx}
                  cy={o.sy}
                  r={5}
                  fill={col}
                  stroke="#0f172a"
                  strokeWidth={1.5}
                  style={{ cursor: 'move' }}
                  onPointerDown={(e) => { e.stopPropagation(); setDrag({ kind: 'sensor', index: i }); }}
                />
                <text x={o.sx + 7} y={o.sy - 5} fill={col} fontSize="9" fontWeight="bold" fontFamily="monospace">
                  {s.id}
                </text>
              </g>
            );
          })}
        </svg>
        <div className="hint" style={{ textAlign: 'center', marginTop: 4 }}>
          Drag cyan vertices, yellow axle, gray caster, or sensor dots. Click small edge dots to add vertices.
        </div>
      </div>

      <h4>Drivetrain, Motors &amp; Electronics</h4>
      <div className="form-grid">
        <label>
          Drive Layout
          <select className="select sm" value={robot.driveType} onChange={(e) => updateRobot({ driveType: e.target.value as DriveType })}>
            <option value="2wd">2WD Differential + Swivel Caster</option>
            <option value="4wd">4WD Skid-Steer (4 Motors)</option>
          </select>
        </label>
        <label>
          Motor Preset
          <select className="select sm" value={robot.motorPreset} onChange={(e) => handleMotorPreset(e.target.value as MotorPreset)}>
            {Object.entries(MOTOR_PRESETS).map(([k, v]) => (
              <option key={k} value={k}>{v.label}</option>
            ))}
            <option value="custom">Custom Motor</option>
          </select>
        </label>
        <label>
          Motor Driver
          <select className="select sm" value={robot.driverPreset} onChange={(e) => handleDriverPreset(e.target.value as DriverPreset)}>
            {Object.entries(DRIVER_PRESETS).map(([k, v]) => (
              <option key={k} value={k}>{v.label}</option>
            ))}
            <option value="custom">Custom Driver</option>
          </select>
        </label>
        <label>
          Controller Board
          <select className="select sm" value={robot.boardPreset} onChange={(e) => updateRobot({ boardPreset: e.target.value as BoardPreset })}>
            <option value="esp32">ESP32 DevKit</option>
            <option value="arduino_uno">Arduino Uno</option>
            <option value="arduino_nano">Arduino Nano</option>
          </select>
        </label>
        <label>Wheelbase B (mm) <input type="number" value={robot.wheelbaseMm} onChange={(e) => updateRobot({ wheelbaseMm: Number(e.target.value) })} /></label>
        <label>Wheel Axle X (mm) <input type="number" value={robot.wheelAxleXMm} onChange={(e) => updateRobot({ wheelAxleXMm: Number(e.target.value) })} /></label>
        {robot.driveType === '4wd' && (
          <label>4WD Axle Half-Span (mm) <input type="number" value={robot.axleHalfSpanMm} onChange={(e) => updateRobot({ axleHalfSpanMm: Number(e.target.value) })} /></label>
        )}
        <label>Wheel Diameter (mm) <input type="number" value={robot.wheelDiameterMm} onChange={(e) => updateRobot({ wheelDiameterMm: Number(e.target.value) })} /></label>
        <label>Loaded RPM @ 6V <input type="number" value={robot.loadedRpmAt6V} onChange={(e) => updateRobot({ motorPreset: 'custom', loadedRpmAt6V: Number(e.target.value) })} /></label>
        <label>Stall Torque (mN·m) <input type="number" value={Math.round(robot.motorStallTorqueNm * 1000)} onChange={(e) => updateRobot({ motorPreset: 'custom', motorStallTorqueNm: Number(e.target.value) / 1000 })} /></label>
        <label>Driver Drop (V) <input type="number" step="0.1" value={robot.driverDropV} onChange={(e) => updateRobot({ driverPreset: 'custom', driverDropV: Number(e.target.value) })} /></label>
        <label>PWM Deadband <input type="number" value={robot.deadbandPwm} onChange={(e) => updateRobot({ driverPreset: 'custom', deadbandPwm: Number(e.target.value) })} /></label>
        <label>Right Mismatch (%) <input type="number" step="1" value={robot.motorMismatchPct} onChange={(e) => updateRobot({ motorMismatchPct: Number(e.target.value) })} /></label>
      </div>

      <h4>Real-World Physics &amp; Floor</h4>
      <div className="form-grid">
        <label>
          Floor Surface
          <select className="select sm" value={robot.floorPreset} onChange={(e) => handleFloorPreset(e.target.value as FloorPreset)}>
            {Object.entries(FLOOR_PRESETS).map(([k, v]) => (
              <option key={k} value={k}>{v.label}</option>
            ))}
            <option value="custom">Custom Friction μ</option>
          </select>
        </label>
        <label>Robot Mass (g) <input type="number" step="10" value={Math.round(robot.massKg * 1000)} onChange={(e) => updateRobot({ massKg: Number(e.target.value) / 1000 })} /></label>
        <label>Tire-Floor Friction μ <input type="number" step="0.05" value={robot.floorFriction} onChange={(e) => updateRobot({ floorPreset: 'custom', floorFriction: Number(e.target.value) })} /></label>
        <label>Wall Bounce (e) <input type="number" step="0.05" value={robot.wallRestitution} onChange={(e) => updateRobot({ wallRestitution: Number(e.target.value) })} /></label>
        <label>Battery Start (V) <input type="number" step="0.1" value={robot.batteryStartV} onChange={(e) => updateRobot({ batteryStartV: Number(e.target.value) })} /></label>
        <label>Battery Capacity (mAh) <input type="number" step="100" value={robot.batteryCapacityMah} onChange={(e) => updateRobot({ batteryCapacityMah: Number(e.target.value) })} /></label>
        <label className="check-label">
          <input type="checkbox" checked={robot.fastDrain} onChange={(e) => updateRobot({ fastDrain: e.target.checked })} />
          Fast Battery Drain Stress Test (120×)
        </label>
      </div>

      <h4>Control Loop Latency &amp; Jitter (Sim-to-Real)</h4>
      <div className="form-grid">
        <label>
          Control Period (ms)
          <input
            type="number"
            min={4}
            max={50}
            value={config.control.periodMs}
            onChange={(e) => onChange({ ...config, control: { ...config.control, periodMs: Number(e.target.value) } })}
          />
        </label>
        <label>
          Actuation Delay (0–3 ticks)
          <input
            type="number"
            min={0}
            max={3}
            value={config.control.actuationDelayTicks}
            onChange={(e) => onChange({ ...config, control: { ...config.control, actuationDelayTicks: Number(e.target.value) } })}
          />
        </label>
        <label>
          Seeded Period Jitter (±ms)
          <input
            type="number"
            step="0.5"
            min={0}
            max={5}
            value={config.control.jitterMs}
            onChange={(e) => onChange({ ...config, control: { ...config.control, jitterMs: Number(e.target.value) } })}
          />
        </label>
        <label className="check-label">
          <input
            type="checkbox"
            checked={config.control.blockingSensorReads}
            onChange={(e) => onChange({ ...config, control: { ...config.control, blockingSensorReads: e.target.checked } })}
          />
          Blocking I2C / pulseIn Read Delays
        </label>
        {config.control.blockingSensorReads && (
          <>
            <label>
              ToF Read Cost (ms)
              <input
                type="number"
                step="0.5"
                value={config.control.tofBlockingMs}
                onChange={(e) => onChange({ ...config, control: { ...config.control, tofBlockingMs: Number(e.target.value) } })}
              />
            </label>
            <label>
              Ultrasonic Read Cost (ms)
              <input
                type="number"
                step="0.5"
                value={config.control.ultrasonicBlockingMs}
                onChange={(e) => onChange({ ...config, control: { ...config.control, ultrasonicBlockingMs: Number(e.target.value) } })}
              />
            </label>
          </>
        )}
      </div>
    </div>
  );
};