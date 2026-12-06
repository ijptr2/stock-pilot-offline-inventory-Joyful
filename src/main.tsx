
import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';

// In production, disable console output to avoid leaking sensitive info
if (import.meta.env.PROD) {
  const noop = () => {};
  // You can choose to preserve warnings/errors by commenting them out
  console.log = noop;
  console.debug = noop;
  console.info = noop;
  console.warn = noop;
  console.error = noop;
}

const container = document.getElementById('root');
if (!container) throw new Error('Root container not found');

const root = createRoot(container);
root.render(<App />);
