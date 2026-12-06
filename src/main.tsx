
import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './index.css';

// In production, also silence console output from libraries (e.g. the Firebase SDK).
// App code logs through utils/logger, which is already silent in production.
/* eslint-disable no-console */
if (import.meta.env.PROD) {
  const noop = () => {};
  console.log = noop;
  console.debug = noop;
  console.info = noop;
  console.warn = noop;
  console.error = noop;
}
/* eslint-enable no-console */

const container = document.getElementById('root');
if (!container) throw new Error('Root container not found');

const root = createRoot(container);
root.render(<App />);
