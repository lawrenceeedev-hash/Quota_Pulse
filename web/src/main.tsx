import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import { App } from './App';
import { PomodoroAlertWindowView } from './components/PomodoroAlertWindowView';

const rootEl = document.getElementById('root');
if (!rootEl) {
  throw new Error('Root element #root not found');
}

const isPomodoroAlertView =
  new URLSearchParams(window.location.search).get('view') === 'pomodoro-alert';

createRoot(rootEl).render(
  <StrictMode>
    {isPomodoroAlertView ? <PomodoroAlertWindowView /> : <App />}
  </StrictMode>,
);
