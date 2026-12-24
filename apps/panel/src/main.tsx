import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App, { preloadRoot } from './App.tsx';

const rootElement = document.getElementById('root');
if (rootElement === null) {
  throw new Error('index.html is missing its #root element.');
}

// The v2 root's module first, so the first render has nothing to suspend on (`preloadRoot`).
void preloadRoot().then(() => {
  createRoot(rootElement).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
});
