import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';

createRoot(document.getElementById('root')!).render(<App />);

if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    const host = window.location.hostname.toLowerCase();
    const isPreviewHost =
      host.endsWith('.run.app') && (host.startsWith('ais-dev-') || host.startsWith('ais-pre-'));
    if (isPreviewHost) return;
    navigator.serviceWorker
      .register('/service-worker.js', { scope: '/', updateViaCache: 'none' })
      .catch((err) => {
        console.warn('Service worker registration skipped:', err);
      });
  });
}
