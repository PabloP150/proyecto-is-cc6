// The UI sends calendar dates ('YYYY-MM-DD') and local date-times ('YYYY-MM-DDTHH:mm[:ss]').
// `new Date('YYYY-MM-DD')` would read the day as UTC midnight, which is the previous evening in
// America/Guatemala; the pool writes local values (useUTC: false), so build them in local time.
const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;
const DATE_TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

const toLocalDate = (value) => {
    if (!value) return null;
    if (value instanceof Date) return value;
    if (typeof value === 'string') {
        if (DATE_ONLY_RE.test(value)) {
            const [y, m, d] = value.split('-').map(Number);
            return new Date(y, m - 1, d, 0, 0, 0, 0);
        }
        if (DATE_TIME_RE.test(value)) {
            const [datePart, timePart] = value.split('T');
            const [y, m, d] = datePart.split('-').map(Number);
            const [hh, mm, ss] = timePart.split(':').map(Number);
            return new Date(y, m - 1, d, hh || 0, mm || 0, ss || 0, 0);
        }
    }
    return new Date(value);
};

module.exports = { toLocalDate, DATE_ONLY_RE };
