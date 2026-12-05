import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { t } from './i18n';
import { takePairingInput } from './pairing-input';
import { initializeAppearance } from './appearance';
import { installViewportMetrics } from './viewport';
import './styles.scss';

initializeAppearance();
installViewportMetrics();
void removeObsoleteWorkers().catch(() => undefined);

let pairingStorage: Storage | undefined;
try { pairingStorage = sessionStorage; } catch { /* blocked store */ }
const initialPairingInput = takePairingInput(location, history, pairingStorage);

const workspacePage = /^\/workspace\/?$/.test(location.pathname);
if (workspacePage) document.title = 'AI Anywhere · ' + t('协作工作台', 'Team workspace');
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App initialPairingInput={initialPairingInput} workspacePage={workspacePage} />
  </StrictMode>,
);

async function removeObsoleteWorkers() {
  try { localStorage.removeItem('codex-anywhere.notifications.enabled'); } catch { /* blocked storage */ }
  if (!('serviceWorker' in navigator)) return;
  const registrations = await navigator.serviceWorker.getRegistrations();
  await Promise.all(registrations.map((registration) => registration.unregister()));
}
