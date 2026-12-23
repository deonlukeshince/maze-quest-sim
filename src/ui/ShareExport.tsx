import React, { useEffect, useMemo, useRef, useState } from 'react';
import { encodeConfigToQuery, exportConfigJson, importConfigJson } from '../sim/share';
import { SimConfig } from '../sim/types';

interface Props {
  config: SimConfig;
  onImport: (cfg: SimConfig, warning: string | null) => void;
  onExportCsv: () => void;
  onClose: () => void;
}

export const ShareExport: React.FC<Props> = ({ config, onImport, onExportCsv, onClose }) => {
  const [jsonText, setJsonText] = useState(() => exportConfigJson(config));
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const shareQuery = useMemo(() => encodeConfigToQuery(config), [config]);
  const urlTooLong = shareQuery.length > 3500;

  useEffect(() => {
    closeBtnRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const handleCopyUrl = async () => {
    const query = encodeConfigToQuery(config);
    const fullUrl = `${window.location.origin}${window.location.pathname}${query}`;
    try {
      await navigator.clipboard.writeText(fullUrl);
      setStatusMsg('Shareable ?cfg= link copied to clipboard.');
      setErrMsg(null);
    } catch {
      setStatusMsg(fullUrl);
    }
  };

  const handleDownloadJson = () => {
    const blob = new Blob([exportConfigJson(config)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `mazesim-v${config.version}-config.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleApplyJson = () => {
    try {
      const res = importConfigJson(jsonText);
      onImport(res.config, res.warning);
      setStatusMsg(res.warning ?? 'Configuration imported successfully.');
      setErrMsg(null);
    } catch (e) {
      setErrMsg(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="share-modal-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="row-between">
          <h3 id="share-modal-title" style={{ margin: 0 }}>Share &amp; Export (Schema v{config.version})</h3>
          <button ref={closeBtnRef} className="btn sm" aria-label="Close dialog" onClick={onClose}>
            Close (Esc)
          </button>
        </div>

        <div className="btn-row" style={{ margin: '10px 0' }}>
          <button className="btn primary" onClick={handleCopyUrl}>Copy Share URL (?cfg=)</button>
          <button className="btn" onClick={handleDownloadJson}>Download Config JSON</button>
          <button className="btn" onClick={onExportCsv}>Download Telemetry CSV</button>
        </div>

        {urlTooLong && (
          <div className="warn-banner" role="status" style={{ marginBottom: 8 }}>
            ⚠ Share URL is {shareQuery.length.toLocaleString()} chars (large custom maze). Some browsers/chat apps truncate long URLs — use <b>Download Config JSON</b> instead.
          </div>
        )}
        {statusMsg && <div className="info-banner" role="status">{statusMsg}</div>}
        {errMsg && <div className="error-banner" role="alert">{errMsg}</div>}

        <label htmlFor="cfg-json-input" className="hint" style={{ display: 'block', margin: '8px 0 4px' }}>
          Paste Config JSON below to import (older schemas auto-migrate safely):
        </label>
        <textarea
          id="cfg-json-input"
          className="code-area"
          style={{ height: 220 }}
          value={jsonText}
          onChange={(e) => setJsonText(e.target.value)}
        />
        <div className="btn-row" style={{ marginTop: 8, justifyContent: 'flex-end' }}>
          <button className="btn primary" onClick={handleApplyJson}>Import JSON</button>
        </div>
      </div>
    </div>
  );
};