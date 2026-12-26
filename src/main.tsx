import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import './index.css';
import {
  bindChunkPreloadErrorRecovery,
  registerAndUpdateServiceWorker,
  stripUpdateReloadParam,
} from './utils/appUpdater';

stripUpdateReloadParam();
bindChunkPreloadErrorRecovery();

createRoot(document.getElementById('root')!).render(<App />);

if (typeof window !== 'undefined') {
  window.addEventListener('load', () => {
    void registerAndUpdateServiceWorker();
  });
}
