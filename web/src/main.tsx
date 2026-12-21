import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import './styles/app.css';

import App from './App';

const container = document.getElementById('root');
if (!container) {
  throw new Error('未找到 #root 挂载点，无法启动应用。');
}

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
