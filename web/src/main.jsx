import { createRoot } from 'react-dom/client';
import { Capacitor } from '@capacitor/core';
import App from './App.jsx';
import './styles.css';
import * as DL from './downloads.js';
import { api } from './api.js';
import { initCar } from './car.js';

const NATIVE = Capacitor.isNativePlatform();

async function start() {
  createRoot(document.getElementById('root')).render(<App />);
  if ('serviceWorker' in navigator && location.protocol === 'https:' && !NATIVE) navigator.serviceWorker.register('/sw.js').catch(() => {});
  if (!NATIVE) return;

  initCar(); // Android Auto menus + voice
  // light status bar icons over the dark UI; back button: back a page, on home move Cortex to the background
  import('@capacitor/status-bar').then(({ StatusBar, Style }) => StatusBar.setStyle({ style: Style.Dark }).catch(() => {}));
  import('@capacitor/app').then(({ App: CapApp }) => CapApp.addListener('backButton', () => {
    const h = location.hash;
    if (h && h !== '#/' && h !== '#') history.back(); else CapApp.minimizeApp();
  }));
  // downloads: folder, forget deleted files, Liked Songs on the phone
  await DL.loadFolder();
  DL.verify();
  setTimeout(() => {
    if (DL.getSetting('autoLiked') === '1') api.list('liked').then((r) => DL.syncLiked(r.songs)).catch(() => {});
  }, 8000);
}
start();
