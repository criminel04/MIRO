import { createRoot } from 'react-dom/client';
import { Root } from './App.tsx';
import './tokens.css';
import './styles.css';
import './premium.css';
createRoot(document.getElementById('root')!).render(<Root />);
if ('serviceWorker' in navigator) window.addEventListener('load', () => { navigator.serviceWorker.register('/sw.js').catch(() => { /* offline shell unavailable */ }); });
