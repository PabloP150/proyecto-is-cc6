// A milestone imported from a task (Flow's "Import Task") keeps the task's id. Before the fix its
// progress and the task's went separate ways: editing one never moved the other.
const { TYPES } = require('tedious');
const tasksModel = require('../../models/tasks.model');
const nodesModel = require('../../models/nodes.model');
const edgesModel = require('../../models/edges.model');
const { execReadCommand, execWriteCommand } = require('../../helpers/execQuery');
const h = require('./helpers');

const importTask = async (gid, tid, percentage) => {
    await execWriteCommand(
        `INSERT INTO dbo.Nodes (nid, gid, name, description, date, completed, x_pos, y_pos, percentage)
         VALUES (@nid, @gid, 'Imported', 'd', '2030-01-01', 0, 0, 0, @percentage)`,
        [h.guid('nid', tid), h.guid('gid', gid), { name: 'percentage', type: TYPES.Int, value: percentage }]
    );
};

const taskPct = async (tid) => (await execReadCommand('SELECT percentage FROM dbo.Tasks WHERE tid = @tid', [h.guid('tid', tid)]))[0]?.percentage;
const node = async (nid) => (await execReadCommand('SELECT percentage, completed FROM dbo.Nodes WHERE nid = @nid', [h.guid('nid', nid)]))[0];

// What the task view's PUT /api/tasks/:id does.
const editTaskProgress = async (gid, tid, percentage) => {
    await tasksModel.updateTask({ tid, gid, name: 'Task', description: 'd', list: 'To Do', datetime: '2030-01-01', percentage });
    await nodesModel.followTaskProgress({ tid, gid, percentage });
};

describe('an imported milestone and its task share their progress', () => {
    let gid;
    beforeEach(async () => {
        const user = await h.createUser('sync');
        gid = await h.createGroup(user.uid);
    });

    it('editing the milestone moves its task', async () => {
        const tid = await h.createTask(gid, { percentage: 0 });
        await importTask(gid, tid, 0);

        await nodesModel.updateNodePercentage({ nid: tid, percentage: 60 });
        expect(await taskPct(tid)).toBe(60);
    });

    it('editing the task moves its milestone, done at 100 % and not done below', async () => {
        const tid = await h.createTask(gid, { percentage: 10 });
        await importTask(gid, tid, 10);

        await editTaskProgress(gid, tid, 100);
        expect(await node(tid)).toEqual({ percentage: 100, completed: true });

        await editTaskProgress(gid, tid, 50);
        expect(await node(tid)).toEqual({ percentage: 50, completed: false });
    });

    it('the milestones a change moves along progressor edges take their tasks with them', async () => {
        const source = await h.createTask(gid, { name: 'API' });
        const target = await h.createTask(gid, { name: 'Release' });
        await importTask(gid, source, 0);
        await importTask(gid, target, 0);
        await h.createEdge(gid, source, target, { prerequisite: false });

        await nodesModel.updateNodePercentage({ nid: source, percentage: 80 });
        expect((await node(target)).percentage).toBe(80);
        expect(await taskPct(target)).toBe(80);

        await editTaskProgress(gid, source, 40);
        expect(await taskPct(target)).toBe(40);
    });

    it('turning an edge into a progressor moves the target task too', async () => {
        const source = await h.createTask(gid);
        const target = await h.createTask(gid);
        await importTask(gid, source, 70);
        await importTask(gid, target, 0);
        const eid = await h.createEdge(gid, source, target, { prerequisite: true });

        await edgesModel.updatePrerequisite({ eid, prerequisite: false });
        expect(await taskPct(target)).toBe(70);
    });

    it('completing the task completes its milestone and moves the ones that depend on it', async () => {
        const source = await h.createTask(gid, { percentage: 30 });
        const target = await h.createTask(gid);
        await importTask(gid, source, 30);
        await importTask(gid, target, 30);
        await h.createEdge(gid, source, target, { prerequisite: false });

        await expect(tasksModel.completeTask(source)).resolves.toEqual(expect.objectContaining({ status: 'completed' }));
        expect(await node(source)).toEqual({ percentage: 100, completed: true });
        expect(await taskPct(target)).toBe(100);
    });

    it('leaves alone a pair that was already out of step and milestones of their own', async () => {
        const edited = await h.createTask(gid);
        const stale = await h.createTask(gid, { percentage: 60 });
        await importTask(gid, edited, 0);
        await importTask(gid, stale, 0); // imported before the fix, never synced
        const own = await h.createNode(gid, { percentage: 5 });

        await nodesModel.updateNodePercentage({ nid: edited, percentage: 20 });
        await nodesModel.updateNodePercentage({ nid: own, percentage: 25 });

        expect(await taskPct(edited)).toBe(20);
        expect(await taskPct(stale)).toBe(60);
        expect((await node(stale)).percentage).toBe(0);
    });

    it('a task without a milestone changes nothing else', async () => {
        const tid = await h.createTask(gid);
        const other = await h.createNode(gid, { percentage: 15 });

        await editTaskProgress(gid, tid, 90);
        expect(await taskPct(tid)).toBe(90);
        expect((await node(other)).percentage).toBe(15);
    });
});
