import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.js';
import './styles/tokens.css';
import './styles/base.css';
import './styles/layout.css';
import './styles/card.css';
import './styles/modal.css';
import './styles/users.css';
import './styles/links.css';
import './styles/detail.css';
import './styles/animation.css';

createRoot(document.getElementById('root')!).render(
  <React.StrictMode><App /></React.StrictMode>,
);
