import React, { useEffect, useRef, useState } from 'react';
import { SimSnapshot } from '../sim/engine';
import { findCheckpointNear } from '../sim/track';
import { RobotPose, Segment, SimConfig, Vec2 } from '../sim/types';
import { ViewTransform, drawSimulationScene } from './canvasDraw';

export type EditTool = 'pan' | 'drawWall' | 'toggleGrid' | 'eraseWall' | 'checkpoint' | 'setStart' | 'setFinish';

interface Props {
  snapshot: SimSnapshot;
  config: SimConfig;
  followRobot: boolean;
  editTool: EditTool;
  darkWallBrush: boolean;
  onAddWall: (seg: Segment) => void;
  onToggleGridWall: (wx: number, wy: number) => void;
  onEraseWall: (wx: number, wy: number) => void;
  onBeginCheckpointDrag: () => void;
  onAddCheckpoint: (wx: number, wy: number) => void;
  onMoveCheckpoint: (id: number, wx: number, wy: number) => void;
  onRemoveCheckpoint: (id: number) => void;
  onSetStart: (pose: RobotPose) => void;
  onSetFinish: (pos: Vec2) => void;
}

export const SimCanvas: React.FC<Props> = ({
  snapshot,
  config,
  followRobot,
  editTool,
  darkWallBrush,
  onAddWall,
  onToggleGridWall,
  onEraseWall,
  onBeginCheckpointDrag,
  onAddCheckpoint,
  onMoveCheckpoint,
  onRemoveCheckpoint,
  onSetStart,
  onSetFinish,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [resizeTick, setResizeTick] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<Vec2>({ x: 0, y: 0 });
  const [panning, setPanning] = useState<{ startClient: Vec2; startPan: Vec2 } | null>(null);
  const [draftStart, setDraftStart] = useState<Vec2 | null>(null);
  const [draftEnd, setDraftEnd] = useState<Vec2 | null>(null);
  const [draggingCpId, setDraggingCpId] = useState<number | null>(null);
  const viewRef = useRef<ViewTransform>({ w: 800, h: 600, scale: 0.35, cx: 0, cy: 0 });

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => setResizeTick((t) => t + 1));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const computeView = (w: number, h: number): ViewTransform => {
    const { track, dynamics } = snapshot;
    const pad = 180;
    const worldW = Math.max(400, track.bounds.maxX - track.bounds.minX + pad * 2);
    const worldH = Math.max(400, track.bounds.maxY - track.bounds.minY + pad * 2);
    const fitScale = Math.min(w / worldW, h / worldH);
    const baseCx = (track.bounds.minX + track.bounds.maxX) * 0.5;
    const baseCy = (track.bounds.minY + track.bounds.maxY) * 0.5;

    if (followRobot) {
      return { w, h, scale: Math.max(fitScale, 0.58) * zoom, cx: dynamics.pose.x, cy: dynamics.pose.y };
    }
    return { w, h, scale: fitScale * zoom, cx: baseCx + pan.x, cy: baseCy + pan.y };
  };

  const clientToWorld = (clientX: number, clientY: number, snapMm = 0): Vec2 => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    const px = clientX - rect.left;
    const py = clientY - rect.top;
    const v = viewRef.current;
    let wx = v.cx + (px - v.w * 0.5) / v.scale;
    let wy = v.cy - (py - v.h * 0.5) / v.scale;
    if (snapMm > 0) {
      wx = Math.round(wx / snapMm) * snapMm;
      wy = Math.round(wy / snapMm) * snapMm;
    }
    return { x: wx, y: wy };
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(300, Math.floor(rect.width));
    const h = Math.max(300, Math.floor(rect.height));
    if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
      canvas.width = w * dpr;
      canvas.height = h * dpr;
    }

    const view = computeView(w, h);
    viewRef.current = view;

    ctx.save();
    ctx.scale(dpr, dpr);
    drawSimulationScene(ctx, {
      snapshot,
      config,
      view,
      draftStart,
      draftEnd,
      draftIsStart: editTool === 'setStart',
      darkWallBrush,
      checkpointEditMode: editTool === 'checkpoint',
    });
    ctx.restore();
  }, [snapshot, config, followRobot, zoom, pan, draftStart, draftEnd, editTool, darkWallBrush, resizeTick]);

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.12 : 0.89;
    setZoom((z) => Math.max(0.35, Math.min(4.5, z * factor)));
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLCanvasElement>) => {
    if (e.key === '+' || e.key === '=') {
      e.preventDefault();
      setZoom((z) => Math.min(4.5, z * 1.2));
    } else if (e.key === '-') {
      e.preventDefault();
      setZoom((z) => Math.max(0.35, z * 0.82));
    } else if (e.key === '0') {
      e.preventDefault();
      setZoom(1);
      setPan({ x: 0, y: 0 });
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      setPan((p) => ({ x: p.x - 80, y: p.y }));
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      setPan((p) => ({ x: p.x + 80, y: p.y }));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setPan((p) => ({ x: p.x, y: p.y + 80 }));
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setPan((p) => ({ x: p.x, y: p.y - 80 }));
    }
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (editTool === 'pan') {
      setPanning({ startClient: { x: e.clientX, y: e.clientY }, startPan: { ...pan } });
      return;
    }
    if (editTool === 'toggleGrid') {
      const pt = clientToWorld(e.clientX, e.clientY);
      onToggleGridWall(pt.x, pt.y);
      return;
    }
    if (editTool === 'eraseWall') {
      const pt = clientToWorld(e.clientX, e.clientY);
      onEraseWall(pt.x, pt.y);
      return;
    }
    if (editTool === 'checkpoint') {
      const rawPt = clientToWorld(e.clientX, e.clientY);
      const hit = findCheckpointNear(snapshot.track, rawPt.x, rawPt.y, 55);
      if (hit) {
        if (e.shiftKey || e.button === 2) {
          onRemoveCheckpoint(hit.id);
        } else {
          onBeginCheckpointDrag();
          setDraggingCpId(hit.id);
        }
      } else if (e.button === 0) {
        const snapPt = clientToWorld(e.clientX, e.clientY, 25);
        onAddCheckpoint(snapPt.x, snapPt.y);
      }
      return;
    }
    if (editTool === 'setFinish') {
      const pt = clientToWorld(e.clientX, e.clientY, 25);
      onSetFinish(pt);
      return;
    }
    if (editTool === 'drawWall' || editTool === 'setStart') {
      const pt = clientToWorld(e.clientX, e.clientY, 25);
      setDraftStart(pt);
      setDraftEnd(pt);
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (panning) {
      const dx = (e.clientX - panning.startClient.x) / viewRef.current.scale;
      const dy = (e.clientY - panning.startClient.y) / viewRef.current.scale;
      setPan({ x: panning.startPan.x - dx, y: panning.startPan.y + dy });
      return;
    }
    if (draggingCpId !== null) {
      const pt = clientToWorld(e.clientX, e.clientY, e.altKey ? 5 : 25);
      onMoveCheckpoint(draggingCpId, pt.x, pt.y);
      return;
    }
    if (draftStart) {
      setDraftEnd(clientToWorld(e.clientX, e.clientY, 25));
    }
  };

  const handlePointerUp = () => {
    if (panning) setPanning(null);
    if (draggingCpId !== null) setDraggingCpId(null);
    if (draftStart && draftEnd) {
      const dist = Math.hypot(draftEnd.x - draftStart.x, draftEnd.y - draftStart.y);
      if (editTool === 'drawWall' && dist >= 25) {
        onAddWall({
          x1: draftStart.x,
          y1: draftStart.y,
          x2: draftEnd.x,
          y2: draftEnd.y,
          reflectivity: darkWallBrush ? 0.35 : 0.92,
        });
      } else if (editTool === 'setStart') {
        const theta = dist >= 15 ? Math.atan2(draftEnd.y - draftStart.y, draftEnd.x - draftStart.x) : 0;
        onSetStart({ x: draftStart.x, y: draftStart.y, theta });
      }
      setDraftStart(null);
      setDraftEnd(null);
    }
  };

  const cursorMap: Record<EditTool, string> = {
    pan: panning ? 'grabbing' : 'grab',
    drawWall: 'crosshair',
    toggleGrid: 'pointer',
    eraseWall: 'not-allowed',
    checkpoint: draggingCpId !== null ? 'grabbing' : 'cell',
    setStart: 'crosshair',
    setFinish: 'crosshair',
  };

  return (
    <div ref={containerRef} style={{ position: 'relative', width: '100%', height: '100%' }}>
      <canvas
        ref={canvasRef}
        tabIndex={0}
        role="img"
        aria-label="Maze simulation viewport. Use arrow keys to pan and +, -, 0 keys to zoom or fit."
        onWheel={handleWheel}
        onKeyDown={handleKeyDown}
        onContextMenu={(e) => { if (editTool === 'checkpoint') e.preventDefault(); }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerLeave={handlePointerUp}
        style={{ width: '100%', height: '100%', display: 'block', borderRadius: 8, cursor: cursorMap[editTool] }}
      />

      {snapshot.generatingMaze && (
        <div className="badge-overlay" role="status" aria-live="polite">
          Generating maze off-thread…
        </div>
      )}

      {editTool === 'checkpoint' && (
        <div className="badge-overlay" style={{ background: 'rgba(14, 116, 144, 0.9)' }}>
          Checkpoint Mode: Click to place · Drag to move · Right-click or Shift+Click to delete
        </div>
      )}

      <div className="zoom-controls" role="group" aria-label="Viewport zoom controls">
        <button className="btn sm" aria-label="Zoom in" onClick={() => setZoom((z) => Math.min(4.5, z * 1.25))}>+</button>
        <button className="btn sm" aria-label="Zoom out" onClick={() => setZoom((z) => Math.max(0.35, z * 0.8))}>−</button>
        <button className="btn sm" aria-label="Fit maze to view" onClick={() => { setZoom(1); setPan({ x: 0, y: 0 }); }}>Fit</button>
      </div>
    </div>
  );
};