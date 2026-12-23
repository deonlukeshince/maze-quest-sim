import React, { useState } from 'react';
import { SimSnapshot } from '../sim/engine';
import { SimConfig } from '../sim/types';
import { MiniMap } from './MiniMap';
import { TelemetryCharts } from './TelemetryCharts';

interface Props {
  snapshot: SimSnapshot;
  config: SimConfig;
  speedMult: number;
  onClearLogs: () => void;
}

export const TelemetryPanel: React.FC<Props> = ({ snapshot, config, speedMult, onClearLogs }) => {
  const [showScope, setShowScope] = useState(true);
  const ctrl = config.control;

  return (
    <div className="panel" role="tabpanel" aria-label="Telemetry and diagnostics">
      <div className="row-between" style={{ marginBottom: 6 }}>
        <h4 style={{ margin: 0 }}>Live Visual Diagnostics</h4>
        <button
          className="btn sm"
          aria-label={showScope ? 'Switch to radar mini-map' : 'Switch to live oscilloscope'}
          onClick={() => setShowScope((s) => !s)}
        >
          {showScope ? 'Show Radar' : 'Show Oscilloscope'}
        </button>
      </div>

      {showScope ? (
        <TelemetryCharts rows={snapshot.recentTelemetry} config={config} />
      ) : (
        <div style={{ display: 'flex', justifyContent: 'center', marginBottom: 8 }}>
          <MiniMap snapshot={snapshot} config={config} />
        </div>
      )}

      {/* Gap 2 & 4: Always show active latency, jitter, blocking, and achieved throughput */}
      <div className="timing-strip" aria-label="Active control loop timing settings">
        <span>Period: <b>{ctrl.periodMs}ms</b> (actual {snapshot.lastControlDtMs.toFixed(1)}ms)</span>
        <span>Delay: <b>{ctrl.actuationDelayTicks}t</b></span>
        <span>Jitter: <b>±{ctrl.jitterMs}ms</b></span>
        <span>Blocking: <b>{ctrl.blockingSensorReads ? 'ON' : 'OFF'}</b></span>
        <span>Step: <b>{snapshot.lastStepExecMs.toFixed(2)}ms</b></span>
        <span>
          Rate:{' '}
          <b style={{ color: snapshot.achievedRate > 0 && snapshot.achievedRate < speedMult * 0.75 ? '#fbbf24' : '#4ade80' }}>
            {snapshot.achievedRate.toFixed(1)}x / {speedMult}x
          </b>
        </span>
      </div>

      <h4>Live Sensors ({config.sensors.length})</h4>
      <table className="tbl">
        <thead>
          <tr><th>ID</th><th>Type</th><th>Dist</th><th>Status</th></tr>
        </thead>
        <tbody>
          {config.sensors.map((sCfg) => {
            const s = snapshot.sensors[sCfg.id];
            if (!s) return null;
            const artifactTag =
              s.artifact === 'crosstalk' ? 'XTALK' : s.artifact === 'multipath' ? 'MULTI' : null;
            return (
              <tr key={sCfg.id}>
                <td><b>{sCfg.id}</b></td>
                <td>{sCfg.type.toUpperCase()}</td>
                <td>{s.status === 'VALID' ? `${s.distMm.toFixed(1)} mm` : s.status}</td>
                <td>
                  <span className={`pill ${s.status.toLowerCase()}`}>{s.status}</span>
                  {artifactTag && <span className="pill invalid" style={{ marginLeft: 4 }}>{artifactTag}</span>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>

      <h4>Electromechanical &amp; Physics</h4>
      <div className="kv-grid">
        <div>PWM L / R: <b>{Math.round(snapshot.command.pwmL)} / {Math.round(snapshot.command.pwmR)}</b></div>
        <div>Speed: <b>{Math.round(snapshot.dynamics.vMmS)} mm/s</b></div>
        <div>Lat Drift: <b>{Math.round(snapshot.dynamics.vLatMmS)} mm/s</b></div>
        <div>Yaw Rate: <b>{((snapshot.dynamics.omegaRadS * 180) / Math.PI).toFixed(1)} °/s</b></div>
        <div>Current: <b>{snapshot.dynamics.currentA.toFixed(2)} A</b></div>
        <div>
          Tire Slip:{' '}
          <b style={{ color: snapshot.dynamics.slipRatio > 0.12 ? '#fbbf24' : '#4ade80' }}>
            {Math.round(snapshot.dynamics.slipRatio * 100)}%
          </b>
        </div>
        <div>Driver Temp: <b>{snapshot.dynamics.driverTempC.toFixed(1)} °C</b></div>
        <div>Brake: <b>{snapshot.command.brakeMode ?? 'coast'}</b></div>
        {snapshot.command.debugMetrics &&
          Object.entries(snapshot.command.debugMetrics).map(([k, v]) => (
            <div key={k}>{k}: <b>{String(v)}</b></div>
          ))}
      </div>

      <div className="row-between" style={{ marginTop: 10 }}>
        <h4 style={{ margin: 0 }}>Console &amp; Events</h4>
        <button className="btn sm" aria-label="Clear console log" onClick={onClearLogs}>Clear</button>
      </div>
      <div className="log-box" role="log" aria-live="polite" style={{ marginTop: 6 }}>
        {snapshot.logs.length === 0 ? 'No events yet.' : snapshot.logs.join('\n')}
      </div>
    </div>
  );
};