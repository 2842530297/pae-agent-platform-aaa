import { Component, type ErrorInfo, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './styles.css';

class Boundary extends Component<{ children: ReactNode }, { err?: string }> {
  state = { err: undefined as string | undefined };
  static getDerivedStateFromError(e: Error) { return { err: e && e.message ? e.message : String(e) }; }
  componentDidCatch(e: Error, info: ErrorInfo) { console.error('kv-app', e, info); }
  render() {
    if (this.state.err) {
      return (
        <main className="app embed" style={{ padding: 16 }}>
          <h1>显存计算</h1>
          <p className="err">页面计算出错：{this.state.err}</p>
          <p className="note">可手选厂商与权重重试。不要关闭本页。</p>
        </main>
      );
    }
    return this.props.children;
  }
}

createRoot(document.getElementById('root')!).render(
  <Boundary><App /></Boundary>,
);
