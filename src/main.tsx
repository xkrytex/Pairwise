import '@fontsource/golos-text/latin-400.css';
import '@fontsource/golos-text/latin-500.css';
import '@fontsource/golos-text/latin-700.css';
import '@fontsource/golos-text/latin-800.css';
import '@fontsource/golos-text/latin-ext-400.css';
import '@fontsource/golos-text/latin-ext-500.css';
import '@fontsource/golos-text/latin-ext-700.css';
import '@fontsource/golos-text/latin-ext-800.css';
import './ui/theme.css';

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { initTheme } from './ui/theme.ts';

initTheme();

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('Root element not found');
}

createRoot(rootElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
