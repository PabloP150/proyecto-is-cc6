// PUT /api/tasks/:id: the milestone imported from the task (same id) follows its progress.
const { ids, registerMocks, applyDefaults, bearer } = require('./support/mocks');

registerMocks();

const request = require('supertest');
const app = require('../../app');

const { ALICE, GROUP_A, TASK_A } = ids;
const BODY = { gid: GROUP_A, name: 'Login page', description: 'd', list: 'To Do', datetime: '2026-12-08T10:30', percentage: 70 };

let m;
beforeEach(() => { m = applyDefaults(); });

describe('editing a task moves its imported milestone', () => {
    test('the milestone gets the new progress in the task group', async () => {
        const res = await request(app).put(`/api/tasks/${TASK_A}`).set(bearer(ALICE)).send(BODY);

        expect(res.status).toBe(200);
        expect(m.nodes.followTaskProgress).toHaveBeenCalledWith({ tid: TASK_A, gid: expect.any(String), percentage: 70 });
        expect(m.nodes.followTaskProgress.mock.calls[0][0].gid.toLowerCase()).toBe(GROUP_A.toLowerCase());
    });

    test('a task that was not updated moves nothing', async () => {
        m.tasks.updateTask.mockResolvedValue(0);

        const res = await request(app).put(`/api/tasks/${TASK_A}`).set(bearer(ALICE)).send(BODY);

        expect(res.status).toBe(200);
        expect(m.nodes.followTaskProgress).not.toHaveBeenCalled();
    });
});
