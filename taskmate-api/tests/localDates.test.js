// Calendar days the UI sends keep their day when written, in the team's zone (America/Guatemala).
// Two causes moved them one day back: `new Date('YYYY-MM-DD')` (UTC midnight = previous evening
// here) for milestones, and tedious' SMALLDATETIME writer, which floors an exact local midnight
// into the previous day in this zone (its 1900 offset, -6:02:04, is rounded to whole minutes).
const ORIGINAL_TZ = process.env.TZ;
process.env.TZ = 'America/Guatemala';

jest.mock('../helpers/execQuery', () => ({ execReadCommand: jest.fn(), execWriteCommand: jest.fn() }));

const { TYPES } = require('tedious');
const { execWriteCommand } = require('../helpers/execQuery');
const { toLocalDate } = require('../helpers/localDate');
const TasksModel = require('../models/tasks.model');
const NodesModel = require('../models/nodes.model');

const TID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const GID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

const daysSince1900 = (y, m, d) => (Date.UTC(y, m - 1, d) - Date.UTC(1900, 0, 1)) / 86400000;
const write = (type, value) => Buffer.concat([...type.generateParameterData({ value }, { useUTC: false })]);
const param = (call, name) => call[1].find((p) => p.name === name);
const local = (date) => [date.getFullYear(), date.getMonth() + 1, date.getDate(), date.getHours(), date.getMinutes()];

afterAll(() => {
    if (ORIGINAL_TZ === undefined) delete process.env.TZ;
    else process.env.TZ = ORIGINAL_TZ;
});

beforeEach(() => {
    execWriteCommand.mockReset();
    execWriteCommand.mockResolvedValue(1);
});

describe('toLocalDate', () => {
    test('a calendar day is local midnight, not UTC', () => {
        expect(local(toLocalDate('2026-12-15'))).toEqual([2026, 12, 15, 0, 0]);
        expect(local(new Date('2026-12-15'))).toEqual([2026, 12, 14, 18, 0]); // what the old code wrote
    });

    test('a local date-time keeps its hour; a Date passes through; empty is null', () => {
        expect(local(toLocalDate('2026-12-08T10:30'))).toEqual([2026, 12, 8, 10, 30]);
        const date = new Date(2026, 0, 2);
        expect(toLocalDate(date)).toBe(date);
        expect(toLocalDate('')).toBeNull();
        expect(toLocalDate(undefined)).toBeNull();
    });
});

describe('what tedious writes for a local midnight (useUTC: false)', () => {
    const midnight = () => toLocalDate('2026-12-06');

    test('DATETIME keeps the day', () => {
        expect(write(TYPES.DateTime, midnight()).readInt32LE(0)).toBe(daysSince1900(2026, 12, 6));
        expect(write(TYPES.DateTime, midnight()).readUInt32LE(4)).toBe(0);
    });

    test('SMALLDATETIME loses it in this zone (the reason the tasks no longer use it)', () => {
        expect(write(TYPES.SmallDateTime, midnight()).readUInt16LE(0)).toBe(daysSince1900(2026, 12, 6) - 1);
    });
});

describe('tasks.model writes the datetime as DATETIME', () => {
    test('addTask and updateTask: a task without time keeps its day', async () => {
        await TasksModel.addTask({ tid: TID, gid: GID, name: 'n', list: 'L', datetime: '2026-12-06T00:00' });
        await TasksModel.updateTask({ tid: TID, gid: GID, name: 'n', list: 'L', datetime: '2026-12-06' });
        for (const call of execWriteCommand.mock.calls) {
            const { type, value } = param(call, 'datetime');
            expect(type).toBe(TYPES.DateTime);
            expect(write(type, value).readInt32LE(0)).toBe(daysSince1900(2026, 12, 6));
        }
    });

    test('updateTaskFromNode with a calendar day moves the task to that day and keeps its time', async () => {
        await TasksModel.updateTaskFromNode({ tid: TID, name: 'n', description: 'd', date: '2026-12-07' });
        const [sql] = execWriteCommand.mock.calls[0];
        expect(sql).toMatch(/datetime = CASE WHEN @keepTime = 1 AND datetime IS NOT NULL\s+THEN DATEADD\(DAY, DATEDIFF\(DAY, datetime, @datetime\), datetime\)\s+ELSE @datetime END/);
        expect(param(execWriteCommand.mock.calls[0], 'keepTime')).toEqual({ name: 'keepTime', type: TYPES.Bit, value: true });
        const { type, value } = param(execWriteCommand.mock.calls[0], 'datetime');
        expect(type).toBe(TYPES.DateTime);
        expect(local(value)).toEqual([2026, 12, 7, 0, 0]);
    });

    test('updateTaskFromNode with a date-time replaces the whole value', async () => {
        await TasksModel.updateTaskFromNode({ tid: TID, name: 'n', date: '2026-12-07T09:15' });
        expect(param(execWriteCommand.mock.calls[0], 'keepTime').value).toBe(false);
        expect(local(param(execWriteCommand.mock.calls[0], 'datetime').value)).toEqual([2026, 12, 7, 9, 15]);
    });
});

describe('nodes.model writes the milestone day as given', () => {
    test('addNode and updateNode send the local calendar day', async () => {
        await NodesModel.addNode({ nid: TID, gid: GID, name: 'n', description: '', date: '2026-12-15', x_pos: 0, y_pos: 0 });
        await NodesModel.updateNode({ nid: TID, name: 'n', description: '', date: '2026-12-15' });
        for (const call of execWriteCommand.mock.calls) {
            const { type, value } = param(call, 'date');
            expect(type).toBe(TYPES.Date);
            expect(local(value)).toEqual([2026, 12, 15, 0, 0]);
        }
    });

    test('a Date from the plan service is used as it is', async () => {
        const date = new Date(2027, 0, 8);
        await NodesModel.addNode({ nid: TID, gid: GID, name: 'n', description: '', date, x_pos: 0, y_pos: 0 });
        expect(param(execWriteCommand.mock.calls[0], 'date').value).toBe(date);
    });
});
