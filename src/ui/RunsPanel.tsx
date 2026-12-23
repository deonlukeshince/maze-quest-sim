import React, { useState } from 'react';
import {
  SavedRunRecord,
  compareRunToBaseline,
  exportRunsCsv,
  findFastestFinishedRun,
} from '../sim/runHistory';
import { RunStats } from '../sim/types';

interface Props {
  runs: SavedRunRecord[];
  currentStats: RunStats | null;
  clockStr: string;
  autoSaveRuns: boolean;
  onToggleAutoSave: (val: boolean) => void;
  onSaveCurrentRun: (label: string) => void;
  onDeleteRun: (id: string) => void;
  onClearRuns: () => void;
}

export const RunsPanel: React.FC<Props> = ({
  runs,
  currentStats,
  clockStr,
  autoSaveRuns,
  onToggleAutoSave,
  onSaveCurrentRun,
  onDeleteRun,
  onClearRuns,
}) => {
  const [label, setLabel] = useState('');
  const [baselineId, setBaselineId] = useState<string | null>(null);

  const fastest = findFastestFinishedRun(runs);
  const baseline =
    runs.find((r) => r.id === baselineId) ?? fastest ?? (runs.length > 0 ? runs[runs.length - 1] : null);
  const maxTimeMs = Math.max(1000, ...runs.map((r) => r.simTimeMs));

  const handleSave = () => {
    onSaveCurrentRun(label);
    setLabel('');
  };

  const handleExportCsv = () => {
    const blob = new Blob([exportRunsCsv(runs)], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `mazesim-run-comparisons.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const fmtDeltaSec = (ms: number) => {
    const sec = ms / 1000;
    const sign = sec > 0 ? '+' : '';
    return `${sign}${sec.toFixed(2)}s`;
  };

  return (
    <div className="panel" role="tabpanel" aria-label="Run timing and iteration comparison">
      <div className="clock-card">
        <div>
          <div className="hint">Real-World Clock</div>
          <div className="clock-val">{clockStr}</div>
        </div>
        <div>
          <div className="hint">Current Track (Sim)</div>
          <div className="clock-val accent">
            {currentStats ? `${(currentStats.simTimeMs / 1000).toFixed(2)}s` : '0.00s'}
          </div>
        </div>
        <div>
          <div className="hint">Real Elapsed (Wall)</div>
          <div className="clock-val">
            {currentStats ? `${(currentStats.wallTimeMs / 1000).toFixed(2)}s` : '0.00s'}
          </div>
        </div>
      </div>

      <h4>Save &amp; Label Design Iteration</h4>
      <div className="btn-row" style={{ marginBottom: 6 }}>
        <input
          className="text-input"
          aria-label="Run design iteration label"
          placeholder="Label (e.g. 300RPM + TB6612 + 5-ToF)"
          value={label}
          onChange={(e) => setLabel(e.target.value)}
        />
        <button
          className="btn sm primary"
          onClick={handleSave}
          disabled={!currentStats || currentStats.simTimeMs <= 0}
        >
          Save Run
        </button>
      </div>

      <div className="row-between" style={{ marginBottom: 8 }}>
        <label className="check-label">
          <input
            type="checkbox"
            checked={autoSaveRuns}
            onChange={(e) => onToggleAutoSave(e.target.checked)}
          />
          Auto-save finished / DQ / timeout runs
        </label>
        <div className="btn-row">
          <button className="btn sm" onClick={handleExportCsv} disabled={runs.length === 0}>CSV</button>
          <button className="btn sm danger" onClick={onClearRuns} disabled={runs.length === 0}>Clear</button>
        </div>
      </div>

      {fastest && (
        <div className="info-banner" style={{ marginBottom: 8 }}>
          Fastest Finished: <b>{(fastest.simTimeMs / 1000).toFixed(2)}s</b> — {fastest.label} (Score {fastest.score})
        </div>
      )}

      <h4>Saved Runs Comparison ({runs.length})</h4>
      {runs.length === 0 ? (
        <div className="hint">
          Run the robot and finish a lap (or click <b>Save Run</b>) to record times and compare design iterations here.
        </div>
      ) : (
        <div className="run-list">
          {runs.map((r) => {
            const isBaseline = baseline?.id === r.id;
            const isFastest = fastest?.id === r.id;
            const cmp = baseline && !isBaseline ? compareRunToBaseline(r, baseline) : null;
            const barPct = Math.max(4, Math.min(100, (r.simTimeMs / maxTimeMs) * 100));
            const statusCls =
              r.status === 'FINISHED' ? 'valid' : r.status === 'TIMEOUT' ? 'open' : 'invalid';
            const contactLimit = r.maxWallContacts > 0 ? String(r.maxWallContacts) : '∞';

            return (
              <div key={r.id} className={`run-card ${isBaseline ? 'baseline' : ''}`}>
                <div className="row-between">
                  <div>
                    <b>{r.label}</b>{' '}
                    {isFastest && <span className="pill valid">BEST</span>}{' '}
                    {isBaseline && <span className="pill open">BASE</span>}
                  </div>
                  <div className="btn-row">
                    <button
                      className="btn sm"
                      onClick={() => setBaselineId(r.id)}
                      disabled={isBaseline}
                      title="Compare all other runs against this run"
                    >
                      Base
                    </button>
                    <button
                      className="btn sm danger"
                      aria-label={`Delete run ${r.label}`}
                      onClick={() => onDeleteRun(r.id)}
                    >
                      ×
                    </button>
                  </div>
                </div>

                <div className="hint" style={{ margin: '2px 0 4px' }}>
                  {r.recordedAtClock} · {r.designSummary}
                </div>

                <div className="run-metrics">
                  <span>
                    Track: <b>{(r.simTimeMs / 1000).toFixed(2)}s</b>
                    {cmp && (
                      <span className={cmp.simDeltaMs <= 0 ? 'delta-good' : 'delta-bad'}>
                        {' '}({fmtDeltaSec(cmp.simDeltaMs)})
                      </span>
                    )}
                  </span>
                  <span>Wall: <b>{(r.wallTimeMs / 1000).toFixed(2)}s</b> ({r.speedMult}x)</span>
                  <span>Score: <b>{r.score}</b></span>
                  <span>CP: <b>{r.checkpointsReached}/{r.totalCheckpoints}</b></span>
                  <span>Hits: <b>{r.wallContacts}/{contactLimit}</b></span>
                  <span><span className={`pill ${statusCls}`}>{r.status}</span></span>
                </div>

                <div className="time-bar-track" aria-hidden="true">
                  <div
                    className={`time-bar-fill ${isFastest ? 'best' : r.status !== 'FINISHED' ? 'fail' : ''}`}
                    style={{ width: `${barPct}%` }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};