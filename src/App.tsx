import React, { useEffect, useRef, useState } from 'react';
import { TEMPLATES, TemplateId } from './sandbox/templates';
import { SimEngine, SimSnapshot } from './sim/engine';
import { SavedMazeEntry, deleteSavedMaze, listSavedMazes, saveMazeToLibrary } from './sim/mazeLibrary';
import {
  SavedRunRecord,
  buildRunRecord,
  clearSavedRuns,
  deleteSavedRun,
  listSavedRuns,
  saveRunRecord,
} from './sim/runHistory';
import { decodeConfigFromQuery } from './sim/share';
import {
  Checkpoint,
  FirmwarePinMap,
  MazeMode,
  RobotPose,
  Segment,
  SimConfig,
  TrackPresetId,
  Vec2,
  createDefaultConfig,
  createRigSensors,
} from './sim/types';
import { ChassisBuilder } from './ui/ChassisBuilder';
import { CodePanel } from './ui/CodePanel';
import { MazePanel } from './ui/MazePanel';
import { RunsPanel } from './ui/RunsPanel';
import { SensorManager } from './ui/SensorManager';
import { ShareExport } from './ui/ShareExport';
import { EditTool, SimCanvas } from './ui/SimCanvas';
import { TelemetryPanel } from './ui/TelemetryPanel';

type RightTab = 'telemetry' | 'runs' | 'sensors' | 'chassis' | 'maze' | 'code';

export default function App() {
  const initialLoad = useRef(decodeConfigFromQuery(window.location.search));
  const [config, setConfig] = useState<SimConfig>(() => initialLoad.current?.config ?? createDefaultConfig());
  const [banner, setBanner] = useState<string | null>(() => initialLoad.current?.warning ?? null);
  const [templateId, setTemplateId] = useState<TemplateId>('phase1to7');
  const [code, setCode] = useState<string>(TEMPLATES[0].code);
  const [appliedCode, setAppliedCode] = useState<string>(TEMPLATES[0].code);
  const [codeError, setCodeError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [speedMult, setSpeedMult] = useState(1);
  const [followRobot, setFollowRobot] = useState(false);
  const [tab, setTab] = useState<RightTab>('telemetry');
  const [editTool, setEditTool] = useState<EditTool>('pan');
  const [darkWallBrush, setDarkWallBrush] = useState(false);
  const [showShare, setShowShare] = useState(false);
  const [savedMazes, setSavedMazes] = useState<SavedMazeEntry[]>(() => listSavedMazes());
  const [savedRuns, setSavedRuns] = useState<SavedRunRecord[]>(() => listSavedRuns());
  const [autoSaveRuns, setAutoSaveRuns] = useState(true);
  const [clockStr, setClockStr] = useState(() => new Date().toLocaleTimeString());

  const engineRef = useRef<SimEngine | null>(null);
  const autoSaveRef = useRef(autoSaveRuns);
  autoSaveRef.current = autoSaveRuns;
  const runLoggedRef = useRef(false);
  const [snapshot, setSnapshot] = useState<SimSnapshot | null>(null);

  useEffect(() => {
    const id = setInterval(() => setClockStr(new Date().toLocaleTimeString()), 1000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    if (config.mazeMode !== 'grid' && editTool === 'toggleGrid') {
      setEditTool('pan');
    }
  }, [config.mazeMode, editTool]);

  useEffect(() => {
    const eng = new SimEngine(config, true);
    engineRef.current = eng;
    eng.loadCode(code)
      .then(() => {
        setAppliedCode(code);
        setSnapshot(eng.getSnapshot());
      })
      .catch((e) => {
        setCodeError(e instanceof Error ? e.message : String(e));
        setSnapshot(eng.getSnapshot());
      });
    return () => {
      eng.destroy();
      engineRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const recordRunSnapshot = (snap: SimSnapshot, customLabel = '') => {
    const eng = engineRef.current;
    if (!eng || snap.stats.simTimeMs <= 0) return;
    const tplName = TEMPLATES.find((t) => t.id === templateId)?.id ?? templateId;
    const rec = buildRunRecord(snap.stats, eng.config, tplName, speedMult, customLabel);
    setSavedRuns(saveRunRecord(rec));
  };

  useEffect(() => {
    if (!running) return;
    let cancelled = false;
    let rafId = 0;
    let lastTime = performance.now();

    const loop = async (now: number) => {
      if (cancelled) return;
      const eng = engineRef.current;
      if (!eng) return;
      const dt = (now - lastTime) / 1000;
      lastTime = now;
      await eng.stepFrame(dt, speedMult);
      if (cancelled) return;

      const snap = eng.getSnapshot();
      setSnapshot(snap);
      if (
        snap.stats.status === 'FINISHED' ||
        snap.stats.status === 'TIMEOUT' ||
        snap.stats.status === 'DISQUALIFIED' ||
        snap.stats.status === 'ERROR'
      ) {
        setRunning(false);
        if (autoSaveRef.current && !runLoggedRef.current && snap.stats.status !== 'ERROR') {
          runLoggedRef.current = true;
          recordRunSnapshot(snap);
        }
        return;
      }
      if (!cancelled) {
        rafId = requestAnimationFrame(loop);
      }
    };

    rafId = requestAnimationFrame(loop);
    return () => {
      cancelled = true;
      cancelAnimationFrame(rafId);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running, speedMult, templateId]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.shiftKey) {
        e.preventDefault();
        if (engineRef.current?.undoEdit()) {
          setRunning(false);
          setConfig(engineRef.current.config);
          setSnapshot(engineRef.current.getSnapshot());
        }
      } else if (
        ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') ||
        ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'z')
      ) {
        e.preventDefault();
        if (engineRef.current?.redoEdit()) {
          setRunning(false);
          setConfig(engineRef.current.config);
          setSnapshot(engineRef.current.getSnapshot());
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const sync = () => {
    const eng = engineRef.current;
    if (!eng) return;
    setConfig(eng.config);
    setSnapshot(eng.getSnapshot());
  };

  const handleRestart = async () => {
    setRunning(false);
    runLoggedRef.current = false;
    await engineRef.current?.restartRun();
    sync();
  };

  const handleApplyConfig = async (next: SimConfig, forceRegenerateMaze = false) => {
    setConfig(next);
    setRunning(false);
    runLoggedRef.current = false;
    const eng = engineRef.current;
    if (!eng) return;
    await eng.applyConfig(next, forceRegenerateMaze);
    sync();
  };

  const handleTemplateChange = async (id: TemplateId) => {
    const tpl = TEMPLATES.find((t) => t.id === id) ?? TEMPLATES[0];
    setTemplateId(tpl.id);
    setCode(tpl.code);
    setCodeError(null);
    setRunning(false);
    runLoggedRef.current = false;
    const eng = engineRef.current;
    if (!eng) return;
    try {
      const nextCfg: SimConfig = { ...config, sensors: createRigSensors(tpl.recommendedRig) };
      await eng.loadCode(tpl.code);
      setAppliedCode(tpl.code);
      await eng.applyConfig(nextCfg);
      sync();
    } catch (err) {
      setCodeError(err instanceof Error ? err.message : String(err));
      sync();
    }
  };

  const handleUpdatePinMap = async (nextPins: FirmwarePinMap) => {
    const nextCfg: SimConfig = { ...config, firmwarePins: nextPins };
    setConfig(nextCfg);
    setCodeError(null);
    setRunning(false);
    runLoggedRef.current = false;
    const eng = engineRef.current;
    if (!eng) return;
    eng.config = { ...eng.config, firmwarePins: nextPins };
    try {
      await eng.loadCode(code);
      setAppliedCode(code);
      await eng.restartRun();
      sync();
    } catch (err) {
      setCodeError(err instanceof Error ? err.message : String(err));
      await eng.restartRun();
      sync();
    }
  };
  const handleApplyCode = async (): Promise<boolean> => {
    setCodeError(null);
    setRunning(false);
    runLoggedRef.current = false;
    const eng = engineRef.current;
    if (!eng) return false;
    try {
      await eng.loadCode(code);
      setAppliedCode(code);
      await eng.restartRun();
      sync();
      return true;
    } catch (err) {
      setAppliedCode(code);
      setCodeError(err instanceof Error ? err.message : String(err));
      await eng.restartRun();
      sync();
      return false;
    }
  };

  // VER-01: Never run stale code when editor has unapplied changes; auto-apply first
  const handleRunToggle = async () => {
    if (running) {
      setRunning(false);
      return;
    }
    if (code !== appliedCode) {
      const ok = await handleApplyCode();
      if (ok) setRunning(true);
      return;
    }
    if (!canStart) return;
    if (stats && (stats.status === 'FINISHED' || stats.status === 'DISQUALIFIED' || stats.status === 'TIMEOUT')) {
      await handleRestart();
      setRunning(true);
    } else {
      setRunning(true);
    }
  };

  const handleExportCsv = () => {
    const eng = engineRef.current;
    if (!eng) return;
    const blob = new Blob([eng.exportTelemetryCsv()], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `mazesim-v5-${config.mazeMode}-${templateId}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleNewRandomMaze = () => {
    const nextSeed = Math.floor(Math.random() * 900000) + 1;
    handleApplyConfig({ ...config, mazeMode: 'grid', gridMaze: { ...config.gridMaze, seed: nextSeed } }, true);
  };

  const handleSaveMaze = (name: string) => {
    const eng = engineRef.current;
    if (!eng) return;
    const updated = saveMazeToLibrary(name, eng.track);
    setSavedMazes(updated);
    setBanner(`Saved layout "${updated[0].name}" to local library.`);
  };

  const handleLoadMaze = async (entry: SavedMazeEntry) => {
    setRunning(false);
    runLoggedRef.current = false;
    await engineRef.current?.loadSavedTrack(entry.track);
    sync();
    setBanner(`Loaded saved layout "${entry.name}".`);
  };

  const handleSaveCurrentRun = (customLabel = '') => {
    if (!snapshot || snapshot.stats.simTimeMs <= 0) return;
    recordRunSnapshot(snapshot, customLabel);
    setBanner(`Saved run (${(snapshot.stats.simTimeMs / 1000).toFixed(2)}s sim / ${(snapshot.stats.wallTimeMs / 1000).toFixed(2)}s wall) to Runs tab.`);
  };

  const getShareableConfig = (): SimConfig => {
    const eng = engineRef.current;
    if (!eng) return config;
    const base: SimConfig = {
      ...config,
      customCheckpoints: eng.track.checkpoints,
    };
    if (eng.track.mode !== 'custom') return base;
    return {
      ...base,
      mazeMode: 'custom',
      customSegments: eng.track.segments,
      customStartPose: eng.track.startPose,
      customFinishPos: eng.track.finishPos,
    };
  };

  const stats = snapshot?.stats;
  const canStart = Boolean(snapshot?.controllerReady) && !codeError;
  const dqLimitLabel = config.rules.maxWallContacts > 0 ? String(config.rules.maxWallContacts) : '∞';
  const displayRunStatus =
    !running && stats?.status === 'RUNNING' ? 'PAUSED' : (stats?.status ?? 'IDLE');
  const runStatusClass =
    displayRunStatus === 'FINISHED'
      ? 'good'
      : displayRunStatus === 'TIMEOUT' || displayRunStatus === 'PAUSED'
      ? 'warn'
      : displayRunStatus === 'DISQUALIFIED' || displayRunStatus === 'ERROR'
      ? 'bad'
      : '';

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="btn-row">
          <div className="brand">MazeSim v5 Studio</div>
          <span className="clock-pill" aria-label="Real-world clock time" title="Current local real-world time">
            {clockStr}
          </span>
        </div>

        <div className="controls">
          <button
            className="btn primary"
            aria-label={running ? 'Pause simulation' : 'Run simulation'}
            disabled={!running && !canStart && code === appliedCode}
            title={
              !running && code !== appliedCode
                ? 'Applies your code edits and starts simulation'
                : !running && !canStart
                ? 'Fix controller code and click Apply & Reset first'
                : undefined
            }
            onClick={handleRunToggle}
          >
            {running ? 'Pause' : code !== appliedCode ? 'Apply & Run' : 'Run'}
          </button>
          <button className="btn" aria-label="Restart robot at start" onClick={handleRestart}>Restart</button>
          <button
            className="btn"
            aria-label="Save current run time"
            disabled={!stats || stats.simTimeMs <= 0}
            onClick={() => handleSaveCurrentRun()}
            title="Save this run's time to compare iterations"
          >
            Save Run
          </button>

          <select className="select" aria-label="Simulation speed multiplier" value={speedMult} onChange={(e) => setSpeedMult(Number(e.target.value))}>
            <option value={0.5}>0.5x</option>
            <option value={1}>1x</option>
            <option value={2}>2x</option>
            <option value={5}>5x</option>
          </select>

          {running && snapshot && (
            <span className="hint" aria-label="Achieved simulation speed">
              ({snapshot.achievedRate.toFixed(1)}x)
            </span>
          )}

          <select
            className="select"
            aria-label="Maze mode"
            value={config.mazeMode}
            onChange={(e) => handleApplyConfig({ ...config, mazeMode: e.target.value as MazeMode }, true)}
          >
            <option value="corridor">Maze: Continuous Corridor</option>
            <option value="grid">Maze: Procedural Grid</option>
            <option value="custom">Maze: Custom Manual Sandbox</option>
          </select>

          {config.mazeMode === 'corridor' && (
            <select
              className="select"
              aria-label="Corridor track preset"
              value={config.trackPreset}
              onChange={(e) => handleApplyConfig({ ...config, trackPreset: e.target.value as TrackPresetId }, true)}
            >
              <option value="mixed">Mixed (90° + Curves + Chicane)</option>
              <option value="chained90">Chained 90° Corners</option>
              <option value="curves">Continuous Curves</option>
            </select>
          )}

          {config.mazeMode === 'grid' && (
            <button className="btn" onClick={handleNewRandomMaze}>New Random Maze</button>
          )}

          <select
            className="select"
            aria-label="Controller template"
            value={templateId}
            onChange={(e) => handleTemplateChange(e.target.value as TemplateId)}
          >
            {TEMPLATES.map((t) => (
              <option key={t.id} value={t.id}>{t.name}</option>
            ))}
          </select>

          <label className="check-label">
            <input type="checkbox" checked={followRobot} onChange={(e) => setFollowRobot(e.target.checked)} />
            Follow
          </label>

          <button className="btn" onClick={() => setShowShare(true)}>Share / Export</button>
        </div>
      </header>

      {banner && (
        <div className="info-banner" role="status" style={{ margin: '6px 12px 0', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span>{banner}</span>
          <button className="btn sm" onClick={() => setBanner(null)}>Dismiss</button>
        </div>
      )}

      <main className="main-grid">
        <section className="stage-col">
          <div className="score-strip score-strip-9" aria-label="Live run metrics">
            <div className="metric"><span>Score</span><strong>{stats?.score ?? 0}</strong></div>
            <div className="metric"><span>Checkpoints</span><strong>{stats?.checkpointsReached ?? 0} / {stats?.totalCheckpoints ?? 0}</strong></div>
            <div className="metric">
              <span>Contacts</span>
              <strong className={(stats?.wallContacts ?? 0) > 0 ? 'bad' : 'good'}>
                {stats?.wallContacts ?? 0} / {dqLimitLabel}
              </strong>
            </div>
            <div className="metric"><span>Track Time</span><strong>{((stats?.simTimeMs ?? 0) / 1000).toFixed(2)}s</strong></div>
            <div className="metric"><span>Real Time</span><strong>{((stats?.wallTimeMs ?? 0) / 1000).toFixed(2)}s</strong></div>
            <div className="metric">
              <span>Min Clear</span>
              <strong>{stats && Number.isFinite(stats.minClearanceMm) ? `${stats.minClearanceMm.toFixed(1)} mm` : '--'}</strong>
            </div>
            <div className="metric"><span>Battery</span><strong>{snapshot ? `${snapshot.dynamics.batteryLoadedV.toFixed(2)}V` : '--'}</strong></div>
            <div className="metric"><span>State</span><strong className="accent">{snapshot?.command.debugState ?? 'IDLE'}</strong></div>
            <div className="metric"><span>Run</span><strong className={runStatusClass}>{displayRunStatus}</strong></div>
          </div>

          <div className="edit-toolbar" role="toolbar" aria-label="Maze layout editing tools">
            <span className="hint" style={{ fontWeight: 600 }}>Layout:</span>
            <button className={editTool === 'pan' ? 'btn sm primary' : 'btn sm'} aria-pressed={editTool === 'pan'} onClick={() => setEditTool('pan')}>View / Pan</button>
            <button className={editTool === 'drawWall' ? 'btn sm primary' : 'btn sm'} aria-pressed={editTool === 'drawWall'} onClick={() => setEditTool('drawWall')}>Draw Wall</button>
            {config.mazeMode === 'grid' && (
              <button className={editTool === 'toggleGrid' ? 'btn sm primary' : 'btn sm'} aria-pressed={editTool === 'toggleGrid'} onClick={() => setEditTool('toggleGrid')}>Toggle Grid</button>
            )}
            <button className={editTool === 'eraseWall' ? 'btn sm primary' : 'btn sm'} aria-pressed={editTool === 'eraseWall'} onClick={() => setEditTool('eraseWall')}>Erase</button>
            <button className={editTool === 'checkpoint' ? 'btn sm primary' : 'btn sm'} aria-pressed={editTool === 'checkpoint'} onClick={() => setEditTool('checkpoint')}>Checkpoints</button>
            <button className={editTool === 'setStart' ? 'btn sm primary' : 'btn sm'} aria-pressed={editTool === 'setStart'} onClick={() => setEditTool('setStart')}>Start</button>
            <button className={editTool === 'setFinish' ? 'btn sm primary' : 'btn sm'} aria-pressed={editTool === 'setFinish'} onClick={() => setEditTool('setFinish')}>Finish</button>
            {editTool === 'drawWall' && (
              <label className="check-label">
                <input type="checkbox" checked={darkWallBrush} onChange={(e) => setDarkWallBrush(e.target.checked)} />
                Dark
              </label>
            )}
            <label className="dq-inline" title="Wall contacts required to disqualify (0 = no disqualification)">
              DQ Hits:
              <input
                type="number"
                min={0}
                max={99}
                aria-label="Contacts required for disqualification"
                value={config.rules.maxWallContacts}
                onChange={(e) =>
                  handleApplyConfig({
                    ...config,
                    rules: { ...config.rules, maxWallContacts: Math.max(0, Math.min(99, Math.round(Number(e.target.value) || 0))) },
                  })
                }
              />
            </label>
            <div className="btn-row" style={{ marginLeft: 'auto' }}>
              <button className="btn sm" aria-label="Undo edit" onClick={() => { if (engineRef.current?.undoEdit()) { setRunning(false); sync(); } }} disabled={!snapshot?.canUndo}>Undo</button>
              <button className="btn sm" aria-label="Redo edit" onClick={() => { if (engineRef.current?.redoEdit()) { setRunning(false); sync(); } }} disabled={!snapshot?.canRedo}>Redo</button>
              <button className="btn sm danger" aria-label="Clear all walls" onClick={() => { setRunning(false); engineRef.current?.editClearWalls(); sync(); }}>Clear</button>
            </div>
          </div>

          {stats?.errorMessage && <div className="error-banner" role="alert">{stats.errorMessage}</div>}

          <div className="canvas-wrap">
            {snapshot && (
              <SimCanvas
                snapshot={snapshot}
                config={config}
                followRobot={followRobot}
                editTool={editTool}
                darkWallBrush={darkWallBrush}
                onAddWall={(seg: Segment) => { engineRef.current?.editAddWall(seg); sync(); }}
                onToggleGridWall={(wx, wy) => { engineRef.current?.editToggleGridWall(wx, wy); sync(); }}
                onEraseWall={(wx, wy) => { engineRef.current?.editRemoveWallNear(wx, wy); sync(); }}
                onBeginCheckpointDrag={() => engineRef.current?.beginBatchEdit()}
                onAddCheckpoint={(wx, wy) => { engineRef.current?.editAddCheckpoint(wx, wy); sync(); }}
                onMoveCheckpoint={(id, wx, wy) => { engineRef.current?.editMoveCheckpoint(id, wx, wy, false); sync(); }}
                onRemoveCheckpoint={(id) => { engineRef.current?.editRemoveCheckpoint(id); sync(); }}
                onSetStart={(pose: RobotPose) => { setRunning(false); engineRef.current?.editSetStartPose(pose); sync(); }}
                onSetFinish={(pos: Vec2) => { engineRef.current?.editSetFinishPos(pos); sync(); }}
              />
            )}
          </div>

          <div className="legend">
            <span>Cyan: ToF Laser</span>
            <span>Amber/Green: Ultrasonic Wave/Echo</span>
            <span>Red Fan: Crosstalk/Multipath</span>
            <span>Orange Tire: Slip</span>
            <span>Delay: {config.control.actuationDelayTicks}t · Jitter: ±{config.control.jitterMs}ms</span>
          </div>
        </section>

        <aside className="side-col">
          <div className="tabs" role="tablist" aria-label="Inspector panels">
            {([
              ['telemetry', 'Telemetry'],
              ['runs', `Runs (${savedRuns.length})`],
              ['sensors', 'Sensors'],
              ['chassis', 'Chassis'],
              ['maze', 'Maze'],
              ['code', 'Code'],
            ] as [RightTab, string][]).map(([id, label]) => (
              <button
                key={id}
                role="tab"
                aria-selected={tab === id}
                className={tab === id ? 'tab active' : 'tab'}
                onClick={() => setTab(id)}
              >
                {label}
              </button>
            ))}
          </div>

          {tab === 'telemetry' && snapshot && (
            <TelemetryPanel
              snapshot={snapshot}
              config={config}
              speedMult={speedMult}
              onClearLogs={() => { engineRef.current?.clearLogs(); sync(); }}
            />
          )}

          {tab === 'runs' && (
            <RunsPanel
              runs={savedRuns}
              currentStats={stats ?? null}
              clockStr={clockStr}
              autoSaveRuns={autoSaveRuns}
              onToggleAutoSave={setAutoSaveRuns}
              onSaveCurrentRun={handleSaveCurrentRun}
              onDeleteRun={(id) => setSavedRuns(deleteSavedRun(id))}
              onClearRuns={() => setSavedRuns(clearSavedRuns())}
            />
          )}

          {tab === 'sensors' && <SensorManager config={config} onChange={(c) => handleApplyConfig(c)} />}
          {tab === 'chassis' && <ChassisBuilder config={config} onChange={(c) => handleApplyConfig(c)} />}

          {tab === 'maze' && snapshot && (
            <MazePanel
              config={config}
              track={snapshot.track}
              savedMazes={savedMazes}
              onApplyConfig={handleApplyConfig}
              onNewRandomMaze={handleNewRandomMaze}
              onAutoPlaceCheckpoints={(count) => { engineRef.current?.editAutoDistributeCheckpoints(count); sync(); }}
              onAddCheckpointDefault={() => {
                const eng = engineRef.current;
                if (!eng) return;
                const b = eng.track.bounds;
                eng.editAddCheckpoint((b.minX + b.maxX) * 0.5, (b.minY + b.maxY) * 0.5);
                sync();
              }}
              onUpdateCheckpoint={(id: number, patch: Partial<Checkpoint>) => {
                engineRef.current?.editUpdateCheckpoint(id, patch);
                sync();
              }}
              onRemoveCheckpoint={(id: number) => {
                engineRef.current?.editRemoveCheckpoint(id);
                sync();
              }}
              onClearCheckpoints={() => {
                engineRef.current?.editClearCheckpoints();
                sync();
              }}
              onActivateCheckpointTool={() => setEditTool('checkpoint')}
              onSaveMaze={handleSaveMaze}
              onLoadMaze={handleLoadMaze}
              onDeleteMaze={(id) => setSavedMazes(deleteSavedMaze(id))}
            />
          )}

          {tab === 'code' && (
            <CodePanel
              code={code}
              sensorIds={config.sensors.map((s) => s.id)}
              pinMap={config.firmwarePins}
              controllerMode={snapshot?.controllerMode ?? 'step'}
              warnings={snapshot?.controllerWarnings ?? []}
              error={codeError}
              hasUnapplied={code !== appliedCode}
              controllerReady={Boolean(snapshot?.controllerReady)}
              onChange={setCode}
              onApply={handleApplyCode}
              onUpdatePinMap={handleUpdatePinMap}
            />
          )}
        </aside>
      </main>

      {showShare && (
        <ShareExport
          config={getShareableConfig()}
          onImport={(cfg, warning) => {
            setBanner(warning);
            handleApplyConfig(cfg, true);
            setShowShare(false);
          }}
          onExportCsv={handleExportCsv}
          onClose={() => setShowShare(false)}
        />
      )}
    </div>
  );
}