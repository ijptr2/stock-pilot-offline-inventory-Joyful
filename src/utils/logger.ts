/* eslint-disable no-console */
// The only place the app writes to the console. Silent in production builds so
// nothing sensitive leaks into users' browser consoles (see no-console in eslint.config.js).
type LogFn = (...args: unknown[]) => void;

const noop: LogFn = () => {};
const enabled = !import.meta.env.PROD;

export const logger: { debug: LogFn; info: LogFn; log: LogFn; warn: LogFn; error: LogFn } = {
  debug: enabled ? console.debug.bind(console) : noop,
  info: enabled ? console.info.bind(console) : noop,
  log: enabled ? console.log.bind(console) : noop,
  warn: enabled ? console.warn.bind(console) : noop,
  error: enabled ? console.error.bind(console) : noop,
};
