import './styles.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './app/App';
import { registerServiceWorker } from './app/sw-register';
import { applyTheme, useTheme } from './lib/theme';
import { installAppHeight } from './lib/viewport';

applyTheme(useTheme.getState().pref);
installAppHeight();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

registerServiceWorker();
