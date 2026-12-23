import React, { useEffect, useState } from 'react';
import { SavedMazeEntry } from '../sim/mazeLibrary';
import { Checkpoint, MazeMode, SimConfig, TrackData, TrackPresetId } from '../sim/types';

interface Props {
  config: SimConfig;
  track: TrackData;
  savedMazes: SavedMazeEntry[];
  onApplyConfig: (next: SimConfig, forceRegenerate?: boolean) => void;
  onNewRandomMaze: () => void;
  onAutoPlaceCheckpoints: (count: number) => void;
  onAddCheckpointDefault: () => void;
  onUpdateCheckpoint: (id: number, patch: Partial<Checkpoint>) => void;
  onRemoveCheckpoint: (id: number) => void;
  onClearCheckpoints: () => void;
  onActivateCheckpointTool: () => void;
  onSaveMaze: (name: string) => void;
  onLoadMaze: (entry: SavedMazeEntry) => void;
  onDeleteMaze: (id: string) => void;
}

export const MazePanel: React.FC<Props> = ({
  config,
  track,
  savedMazes,
  onApplyConfig,
  onNewRandomMaze,
  onAutoPlaceCheckpoints,
  onAddCheckpointDefault,
  onUpdateCheckpoint,
  onRemoveCheckpoint,
  onClearCheckpoints,
  onActivateCheckpointTool,
  onSaveMaze,
  onLoadMaze,
  onDeleteMaze,
}) => {
  const [mazeNameInput, setMazeNameInput] = useState('');
  const [cpCountDraft, setCpCountDraft] = useState<number>(track.checkpoints.length);
  useEffect(() => { setCpCountDraft(track.checkpoints.length); }, [track.checkpoints.length]);

  const handleSave = () => {
    onSaveMaze(mazeNameInput || `${config.mazeMode} layout`);
    setMazeNameInput('');
  };

  return (
    <div className="panel form-grid" role="tabpanel" aria-label="Maze layout and rules configuration">
      <h4>Competition Rules &amp; Checkpoints</h4>
      <label title="Number of wall contacts before run is disqualified (0 = never disqualify)">
        Contacts to Disqualify (0 = off)
        <input
          type="number"
          min={0}
          max={99}
          aria-label="Contacts required for disqualification"
          value={config.rules.maxWallContacts}
          onChange={(e) =>
            onApplyConfig({
              ...config,
              rules: { ...config.rules, maxWallContacts: Math.max(0, Math.min(99, Math.round(Number(e.target.value) || 0))) },
            })
          }
        />
      </label>

      <label title="Auto-distribute N checkpoints along the track path">
        Number of Checkpoints (0–30)
        <div className="btn-row">
          <input
            type="number"
            min={0}
            max={30}
            style={{ width: 62 }}
            aria-label="Number of checkpoints"
            value={cpCountDraft}
            onChange={(e) => setCpCountDraft(Math.max(0, Math.min(30, Math.round(Number(e.target.value) || 0))))}
          />
          <button
            className="btn sm primary"
            onClick={() => onAutoPlaceCheckpoints(cpCountDraft)}
            title="Auto-place this many checkpoints along the current path"
          >
            Auto-Place
          </button>
        </div>
      </label>

      <div className="btn-row">
        <button className="btn sm primary" onClick={onActivateCheckpointTool}>
          Place / Drag on Canvas
        </button>
        <button className="btn sm" onClick={onAddCheckpointDefault} disabled={track.checkpoints.length >= 30}>
          + Add
        </button>
        <button className="btn sm danger" onClick={onClearCheckpoints} disabled={track.checkpoints.length === 0}>
          Clear ({track.checkpoints.length})
        </button>
      </div>

      {track.checkpoints.length > 0 && (
        <div className="cp-list">
          {track.checkpoints.map((cp) => (
            <div key={cp.id} className="cp-row">
              <span className="cp-badge">#{cp.id}</span>
              <label className="cp-field">
                X
                <input
                  type="number"
                  step={25}
                  value={Math.round(cp.x)}
                  onChange={(e) => onUpdateCheckpoint(cp.id, { x: Number(e.target.value) })}
                />
              </label>
              <label className="cp-field">
                Y
                <input
                  type="number"
                  step={25}
                  value={Math.round(cp.y)}
                  onChange={(e) => onUpdateCheckpoint(cp.id, { y: Number(e.target.value) })}
                />
              </label>
              <label className="cp-field">
                R
                <input
                  type="number"
                  step={10}
                  value={Math.round(cp.radiusMm)}
                  onChange={(e) => onUpdateCheckpoint(cp.id, { radiusMm: Number(e.target.value) })}
                />
              </label>
              <button
                className="btn sm danger"
                aria-label={`Delete checkpoint ${cp.id}`}
                onClick={() => onRemoveCheckpoint(cp.id)}
              >
                ×
              </button>
            </div>
          ))}
        </div>
      )}

      <h4>Maze Mode &amp; Dimensions</h4>
      <label>
        Mode
        <select
          className="select sm"
          aria-label="Maze mode"
          value={config.mazeMode}
          onChange={(e) => onApplyConfig({ ...config, mazeMode: e.target.value as MazeMode }, true)}
        >
          <option value="corridor">Continuous Corridor</option>
          <option value="grid">Procedural Grid Maze</option>
          <option value="custom">Custom Manual Sandbox</option>
        </select>
      </label>

      {config.mazeMode === 'corridor' && (
        <>
          <label>
            Preset
            <select
              className="select sm"
              aria-label="Corridor preset"
              value={config.trackPreset}
              onChange={(e) => onApplyConfig({ ...config, trackPreset: e.target.value as TrackPresetId }, true)}
            >
              <option value="mixed">Mixed (90° + Curves + Chicane)</option>
              <option value="chained90">Chained 90° Corners</option>
              <option value="curves">Continuous Curves</option>
            </select>
          </label>
          <label>
            Corridor Width (mm)
            <input
              type="number"
              value={config.corridorWidthMm}
              onChange={(e) => onApplyConfig({ ...config, corridorWidthMm: Number(e.target.value) }, true)}
            />
          </label>
        </>
      )}

      {config.mazeMode === 'grid' && (
        <>
          <label>Rows (3–25) <input type="number" value={config.gridMaze.rows} onChange={(e) => onApplyConfig({ ...config, gridMaze: { ...config.gridMaze, rows: Number(e.target.value) } }, true)} /></label>
          <label>Cols (3–25) <input type="number" value={config.gridMaze.cols} onChange={(e) => onApplyConfig({ ...config, gridMaze: { ...config.gridMaze, cols: Number(e.target.value) } }, true)} /></label>
          <label>Cell Width (mm) <input type="number" value={config.gridMaze.cellWidthMm} onChange={(e) => onApplyConfig({ ...config, gridMaze: { ...config.gridMaze, cellWidthMm: Number(e.target.value) } }, true)} /></label>
          <label>Cell Height (mm) <input type="number" value={config.gridMaze.cellHeightMm} onChange={(e) => onApplyConfig({ ...config, gridMaze: { ...config.gridMaze, cellHeightMm: Number(e.target.value) } }, true)} /></label>
          <label>Wall Thickness (mm) <input type="number" value={config.gridMaze.wallThicknessMm} onChange={(e) => onApplyConfig({ ...config, gridMaze: { ...config.gridMaze, wallThicknessMm: Number(e.target.value) } })} /></label>
          <label>Loops (%) <input type="number" value={config.gridMaze.loopPct} onChange={(e) => onApplyConfig({ ...config, gridMaze: { ...config.gridMaze, loopPct: Number(e.target.value) } }, true)} /></label>
          <label>Seed <input type="number" value={config.gridMaze.seed} onChange={(e) => onApplyConfig({ ...config, gridMaze: { ...config.gridMaze, seed: Number(e.target.value) } }, true)} /></label>
          <button className="btn primary" onClick={onNewRandomMaze}>Generate New Random Grid</button>
        </>
      )}

      <h4>Saved Custom Layouts ({savedMazes.length})</h4>
      <div className="btn-row">
        <input
          className="text-input"
          aria-label="Custom layout name"
          placeholder="Layout name (e.g. Lab Test 1)"
          value={mazeNameInput}
          onChange={(e) => setMazeNameInput(e.target.value)}
        />
        <button className="btn sm primary" onClick={handleSave}>Save Current</button>
      </div>

      {savedMazes.length === 0 ? (
        <div className="hint">No saved layouts yet. Draw walls or place checkpoints, name it, and click Save Current.</div>
      ) : (
        <div className="saved-list">
          {savedMazes.map((entry) => (
            <div key={entry.id} className="saved-item">
              <div>
                <b>{entry.name}</b>
                <div className="hint">
                  {entry.track.segments.length} walls · {entry.track.checkpoints.length} CPs · {entry.savedAt}
                </div>
              </div>
              <div className="btn-row">
                <button className="btn sm primary" aria-label={`Load ${entry.name}`} onClick={() => onLoadMaze(entry)}>Load</button>
                <button className="btn sm danger" aria-label={`Delete ${entry.name}`} onClick={() => onDeleteMaze(entry.id)}>×</button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};