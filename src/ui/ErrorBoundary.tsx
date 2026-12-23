import React from 'react';

interface State {
  error: Error | null;
}

export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  handleRecover = () => {
    // Strip potentially corrupt ?cfg= query and reload cleanly
    window.location.href = `${window.location.origin}${window.location.pathname}`;
  };

  render() {
    if (this.state.error) {
      return (
        <div style={{ padding: 24, maxWidth: 640, margin: '48px auto', background: '#111827', border: '1px solid #ef4444', borderRadius: 10, color: '#f8fafc', fontFamily: 'system-ui, sans-serif' }}>
          <h2 style={{ marginTop: 0, color: '#fca5a5' }}>MazeSim Studio encountered an unexpected UI error</h2>
          <pre style={{ background: '#0b1120', padding: 12, borderRadius: 6, overflow: 'auto', fontSize: 12, color: '#fecaca' }}>
            {this.state.error.message}
          </pre>
          <button
            onClick={this.handleRecover}
            style={{ background: '#2563eb', color: '#fff', border: 'none', padding: '8px 14px', borderRadius: 6, cursor: 'pointer', fontWeight: 600 }}
          >
            Reset &amp; Reload Simulator
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}