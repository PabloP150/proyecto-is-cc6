import { parseCalendarDate, toDateInputValue } from '../dates';

// Calendar days must not move with the time zone: run the checks in America/Guatemala (UTC-6),
// where `new Date('YYYY-MM-DD')` is the previous evening.
const ORIGINAL_TZ = process.env.TZ;
beforeAll(() => { process.env.TZ = 'America/Guatemala'; });
afterAll(() => {
  if (ORIGINAL_TZ === undefined) delete process.env.TZ;
  else process.env.TZ = ORIGINAL_TZ;
});

describe('calendar dates', () => {
  it('reads YYYY-MM-DD as that local day', () => {
    const date = parseCalendarDate('2026-12-15');
    expect([date.getFullYear(), date.getMonth() + 1, date.getDate(), date.getHours()]).toEqual([2026, 12, 15, 0]);
    expect(new Date('2026-12-15').getDate()).toBe(14); // what the old code showed
  });

  it('gives the date input the same day it was given', () => {
    expect(toDateInputValue('2026-12-15')).toBe('2026-12-15');
    expect(toDateInputValue('2026-12-08T10:00')).toBe('2026-12-08');
    // The API sends a DATE as local midnight in ISO form (06:00 UTC here).
    expect(toDateInputValue('2026-12-14T06:00:00.000Z')).toBe('2026-12-14');
    expect(toDateInputValue(new Date(2026, 11, 31, 23, 30))).toBe('2026-12-31');
  });

  it('empty or invalid values give nothing', () => {
    expect(parseCalendarDate('')).toBeNull();
    expect(parseCalendarDate('not a date')).toBeNull();
    expect(toDateInputValue(null)).toBe('');
    expect(toDateInputValue('nope')).toBe('');
  });
});
