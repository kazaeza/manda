import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/global.css';
import App from './App';

// Resolve relative to document.baseURI so CSS url() works identically under Vite dev,
// GitHub Pages (/manda/), local preview, and MAX Mini App without resolving against dist/assets/.
const paperGrainHref = new URL('./assets/paper_grain_tile.webp', document.baseURI).href;
document.documentElement.style.setProperty(
  '--paper-grain-url',
  `url("${paperGrainHref}")`,
);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
