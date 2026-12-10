// What SQL Server stores for the calendar days the UI sends, in the team's zone (America/Guatemala).
// Before the fix a task saved for 6 Dec was stored on 5 Dec 00:00 (tedious' SMALLDATETIME writer)
// and a milestone for 15 Dec on 14 Dec (`new Date('2026-12-15')` is UTC midnight).
const ORIGINAL_TZ = process.env.TZ;
process.env.TZ = 'America/Guatemala';

const { v4: uuidv4 } = require('uuid');
const tasksModel = require('../../models/tasks.model');
const nodesModel = require('../../models/nodes.model');
const groupModel = require('../../models/group.model');
const { execReadCommand } = require('../../helpers/execQuery');
const h = require('./helpers');

afterAll(() => {
    if (ORIGINAL_TZ === undefined) delete process.env.TZ;
    else process.env.TZ = ORIGINAL_TZ;
});

const storedTask = async (tid) => (await execReadCommand(
    'SELECT CONVERT(varchar(16), datetime, 120) AS at FROM dbo.Tasks WHERE tid = @tid', [h.guid('tid', tid)]
))[0].at;
const storedNode = async (nid) => (await execReadCommand(
    'SELECT CONVERT(varchar(10), date, 120) AS day FROM dbo.Nodes WHERE nid = @nid', [h.guid('nid', nid)]
))[0].day;

describe('calendar days keep their day in America/Guatemala', () => {
    let gid;
    beforeAll(async () => {
        const user = await h.createUser('day');
        gid = await h.createGroup(user.uid);
    });

    const task = (tid, datetime) => ({ tid, gid, name: 'Login page', description: '', list: 'To Do', datetime, percentage: 0 });

    it('a task created or edited for a day at midnight stays on that day', async () => {
        const tid = uuidv4();
        await tasksModel.addTask(task(tid, '2026-12-06T00:00'));
        expect(await storedTask(tid)).toBe('2026-12-06 00:00');

        await tasksModel.updateTask(task(tid, '2026-12-07'));
        expect(await storedTask(tid)).toBe('2026-12-07 00:00');

        await tasksModel.updateTask(task(tid, '2026-12-07T18:45'));
        expect(await storedTask(tid)).toBe('2026-12-07 18:45');
    });

    it('editing the milestone of a task moves it to the new day and keeps its time', async () => {
        const tid = uuidv4();
        await tasksModel.addTask(task(tid, '2026-12-08T10:30'));

        await tasksModel.updateTaskFromNode({ tid, name: 'Login page', description: '', date: '2026-12-09' });
        expect(await storedTask(tid)).toBe('2026-12-09 10:30');

        await tasksModel.updateTaskFromNode({ tid, name: 'Login page', description: '', date: '2026-12-10T09:15' });
        expect(await storedTask(tid)).toBe('2026-12-10 09:15');
    });

    it('a milestone created or edited for a day is stored on that day', async () => {
        const nid = uuidv4();
        await nodesModel.addNode({ nid, gid, name: 'Diseño listo', description: '', date: '2026-12-15', completed: false, percentage: 0, x_pos: 10, y_pos: 10 });
        expect(await storedNode(nid)).toBe('2026-12-15');

        await nodesModel.updateNode({ nid, name: 'Diseño listo', description: '', date: '2026-12-14' });
        expect(await storedNode(nid)).toBe('2026-12-14');
    });
});

describe('group.getGroupsByUserId', () => {
    it('lists the groups in the order the user joined them, so "the first group" is always the same', async () => {
        const user = await h.createUser('order');
        const owner = await h.createUser('owner');
        const newest = await h.createGroup(user.uid, 'A newest');
        const oldest = await h.createGroup(owner.uid, 'Z oldest');
        await h.addMember(user.uid, oldest);
        await h.setJoinedAt(user.uid, oldest, '2026-01-01T00:00:00Z');
        await h.setJoinedAt(user.uid, newest, '2026-06-01T00:00:00Z');

        const groups = await groupModel.getGroupsByUserId(user.uid);
        expect(groups.map((g) => g.name)).toEqual(['Z oldest', 'A newest']);
    });
});
