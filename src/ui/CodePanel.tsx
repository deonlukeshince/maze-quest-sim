import React, { useMemo, useRef, useState } from 'react';
import { DEFAULT_PIN_MAP, FirmwarePinMap, detectPinsFromSketch } from '../sandbox/firmware';

interface Props {
  code: string;
  sensorIds: string[];
  pinMap: FirmwarePinMap;
  controllerMode: 'step' | 'arduino';
  warnings: string[];
  error: string | null;
  hasUnapplied: boolean;
  controllerReady: boolean;
  onChange: (code: string) => void;
  onApply: () => void;
  onUpdatePinMap: (next: FirmwarePinMap) => void;
}

const TOKEN_RE =
  /(\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|#\s*(?:define|include)\b|\b(?:function|let|const|var|return|if|else|for|while|break|continue|true|false|null|undefined|void|int|float|double|bool|boolean|long|short|byte|char|unsigned|static|HIGH|LOW|INPUT|OUTPUT|INPUT_PULLUP)\b|\b\d+(?:\.\d+)?\b)/g;

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function highlightCode(src: string): string {
  let out = '';
  let lastIdx = 0;
  TOKEN_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = TOKEN_RE.exec(src)) !== null) {
    if (m.index > lastIdx) out += escapeHtml(src.slice(lastIdx, m.index));
    const tok = m[0];
    let cls = 'tok-kw';
    if (tok.startsWith('//') || tok.startsWith('/*')) cls = 'tok-com';
    else if (tok.startsWith('"') || tok.startsWith("'") || tok.startsWith('`')) cls = 'tok-str';
    else if (tok.startsWith('#')) cls = 'tok-pre';
    else if (/^\d/.test(tok)) cls = 'tok-num';
    out += `<span class="${cls}">${escapeHtml(tok)}</span>`;
    lastIdx = m.index + tok.length;
  }
  if (lastIdx < src.length) out += escapeHtml(src.slice(lastIdx));
  return out + '\n';
}

export const CodePanel: React.FC<Props> = ({
  code,
  sensorIds,
  pinMap,
  controllerMode,
  warnings,
  error,
  hasUnapplied,
  controllerReady,
  onChange,
  onApply,
  onUpdatePinMap,
}) => {
  const preRef = useRef<HTMLPreElement | null>(null);
  const gutterRef = useRef<HTMLDivElement | null>(null);
  const [showPins, setShowPins] = useState(false);
  const [pinNote, setPinNote] = useState<string | null>(null);

  const highlightedHtml = useMemo(() => highlightCode(code), [code]);
  const lineCount = useMemo(() => code.split('\n').length, [code]);

  const handleScroll = (e: React.UIEvent<HTMLTextAreaElement>) => {
    const el = e.currentTarget;
    if (preRef.current) {
      preRef.current.scrollTop = el.scrollTop;
      preRef.current.scrollLeft = el.scrollLeft;
    }
    if (gutterRef.current) {
      gutterRef.current.scrollTop = el.scrollTop;
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      onApply();
      return;
    }
    if (e.key === 'Tab') {
      e.preventDefault();
      const ta = e.currentTarget;
      const start = ta.selectionStart;
      const end = ta.selectionEnd;
      const next = code.slice(0, start) + '  ' + code.slice(end);
      onChange(next);
      requestAnimationFrame(() => {
        ta.selectionStart = ta.selectionEnd = start + 2;
      });
    }
  };

  const getEchoPinFor = (sensorId: string): string => {
    const entry = Object.entries(pinMap.sensorEchoPins).find(([, id]) => id === sensorId);
    return entry ? entry[0] : '';
  };

  const setEchoPinFor = (sensorId: string, rawVal: string) => {
    const nextEcho: Record<number, string> = {};
    for (const [k, v] of Object.entries(pinMap.sensorEchoPins)) {
      if (v !== sensorId) nextEcho[Number(k)] = v;
    }
    const parsed = Math.round(Number(rawVal));
    if (rawVal.trim() !== '' && Number.isFinite(parsed) && parsed >= 0 && parsed <= 99) {
      nextEcho[parsed] = sensorId;
    }
    onUpdatePinMap({ ...pinMap, sensorEchoPins: nextEcho });
  };

  const handleAutoDetect = () => {
    const res = detectPinsFromSketch(code, sensorIds, pinMap);
    if (res.detectedCount === 0) {
      setPinNote('No motor/echo pin declarations detected in sketch. Set pins manually below.');
      return;
    }
    onUpdatePinMap(res.pinMap);
    setPinNote(res.note ?? `Auto-mapped ${res.detectedCount} pins from sketch.`);
  };

  const applyEsp32Preset = () => {
    setPinNote('Loaded ESP32 default pins.');
    onUpdatePinMap({
      ...DEFAULT_PIN_MAP,
      sensorEchoPins: { ...DEFAULT_PIN_MAP.sensorEchoPins },
      sensorTrigPins: { ...DEFAULT_PIN_MAP.sensorTrigPins },
    });
  };

  const applyUnoPreset = () => {
    const echo: Record<number, string> = {};
    const unoEchoOrder = [9, 7, 13, 10, 12];
    sensorIds.forEach((id, i) => {
      if (i < unoEchoOrder.length) echo[unoEchoOrder[i]] = id;
    });
    setPinNote(`Loaded Arduino Uno pins (ENA=3, IN1=2, IN2=4, ENB=11, IN3=5, IN4=6).`);
    onUpdatePinMap({
      ENA: 3,
      IN1: 2,
      IN2: 4,
      ENB: 11,
      IN3: 5,
      IN4: 6,
      sensorEchoPins: echo,
      sensorTrigPins: {},
    });
  };

  return (
    <div className="panel code-panel" role="tabpanel" aria-label="Controller code editor">
      <div className="code-actions">
        <div className="btn-row">
          <button className="btn primary" onClick={onApply} title="Apply & Reset (Ctrl+Enter)">
            Apply &amp; Reset
          </button>
          <span className={controllerReady ? 'pill valid' : 'pill invalid'}>
            {!controllerReady ? 'Not Loaded' : controllerMode === 'arduino' ? 'Arduino GPIO' : 'JS step()'}
          </span>
          {hasUnapplied && <span className="pill open">Unapplied</span>}
        </div>
        <button className="btn sm" onClick={() => setShowPins((p) => !p)}>
          {showPins ? 'Hide Pin Map' : 'Pin Map'}
        </button>
      </div>

      <div className="hint">
        IDs: <b>{sensorIds.join(', ')}</b> · Ctrl+Enter to apply · Watchdog: 2-miss 60ms · Client-side containment (runs locally; shared links never run code)
      </div>

      {showPins && (
        <div className="pin-sheet">
          <div className="row-between" style={{ marginBottom: 6 }}>
            <b>Virtual GPIO Pin Map (Arduino / ESP32)</b>
            <div className="btn-row">
              <button className="btn sm primary" onClick={handleAutoDetect}>Auto-Fill from Sketch</button>
              <button className="btn sm" onClick={applyEsp32Preset}>ESP32</button>
              <button className="btn sm" onClick={applyUnoPreset}>Uno</button>
            </div>
          </div>

          <div className="sensor-fields" style={{ gridTemplateColumns: 'repeat(3, 1fr)', marginBottom: 6 }}>
            {(['ENA', 'IN1', 'IN2', 'ENB', 'IN3', 'IN4'] as const).map((k) => (
              <label key={k}>
                {k}
                <input
                  type="number"
                  min={0}
                  max={99}
                  value={pinMap[k]}
                  onChange={(e) => onUpdatePinMap({ ...pinMap, [k]: Math.max(0, Math.min(99, Math.round(Number(e.target.value) || 0))) })}
                />
              </label>
            ))}
          </div>

          <div className="hint" style={{ marginBottom: 4 }}>Echo Pins for pulseIn() (matches active sensors):</div>
          <div className="sensor-fields" style={{ gridTemplateColumns: 'repeat(3, 1fr)' }}>
            {sensorIds.map((id) => (
              <label key={id}>
                Echo {id}
                <input
                  type="number"
                  min={0}
                  max={99}
                  placeholder="--"
                  value={getEchoPinFor(id)}
                  onChange={(e) => setEchoPinFor(id, e.target.value)}
                />
              </label>
            ))}
          </div>

          {pinNote && <div className="hint" style={{ color: '#bae6fd', marginTop: 6 }}>{pinNote}</div>}
        </div>
      )}

      {error && (
        <div className="error-banner" role="alert">
          {error}
        </div>
      )}

      {warnings.length > 0 && (
        <div className="warn-banner" role="status">
          {warnings.map((w, i) => (
            <div key={i}>⚠ {w}</div>
          ))}
        </div>
      )}

      <div className="editor-shell">
        <div ref={gutterRef} className="editor-gutter" aria-hidden="true">
          {Array.from({ length: lineCount }, (_, i) => (
            <div key={i}>{i + 1}</div>
          ))}
        </div>
        <div className="editor-stage">
          <pre
            ref={preRef}
            className="editor-highlight"
            aria-hidden="true"
            dangerouslySetInnerHTML={{ __html: highlightedHtml }}
          />
          <textarea
            className="editor-input"
            aria-label="Controller source code"
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            value={code}
            onScroll={handleScroll}
            onKeyDown={handleKeyDown}
            onChange={(e) => onChange(e.target.value)}
          />
        </div>
      </div>
    </div>
  );
};