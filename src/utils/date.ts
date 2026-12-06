// Date helpers that work in the user's LOCAL timezone.
// `toISOString()` is always UTC, which shifts transactions made shortly after
// local midnight onto the previous day (e.g. 00:00–02:00 in UTC+2).

const pad = (n: number) => String(n).padStart(2, '0');

const toDate = (value: Date | string | number): Date =>
  value instanceof Date ? value : new Date(value);

/** Local calendar day as `YYYY-MM-DD`. */
export const toLocalDateKey = (value: Date | string | number = new Date()): string => {
  const d = toDate(value);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

/** Local date-time as `YYYY-MM-DDTHH:mm`, the format `<input type="datetime-local">` expects. */
export const toLocalDateTimeInput = (value: Date | string | number = new Date()): string => {
  const d = toDate(value);
  return `${toLocalDateKey(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
