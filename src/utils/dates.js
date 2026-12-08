// Milestone dates are calendar days. `new Date('YYYY-MM-DD')` reads one as UTC midnight, which is
// the previous evening in America/Guatemala, so date-only strings are built in local time here.
const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

const pad = (n) => String(n).padStart(2, '0');

/** A Date for a calendar day ('YYYY-MM-DD' → local midnight) or any other date value; null if invalid. */
export const parseCalendarDate = (value) => {
  if (!value) return null;
  const match = typeof value === 'string' && DATE_ONLY_RE.exec(value);
  const date = match ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])) : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
};

/** The value for an <input type="date">: the local calendar day, 'YYYY-MM-DD', or '' if invalid. */
export const toDateInputValue = (value) => {
  if (typeof value === 'string' && DATE_ONLY_RE.test(value)) return value;
  const date = parseCalendarDate(value);
  return date ? `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` : '';
};
