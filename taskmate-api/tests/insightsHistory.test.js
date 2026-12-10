const { EventEmitter } = require('events');
const InsightsHistory = require('../services/insightsHistory');

const USER = 'AAAAAAAA-0000-4000-8000-000000000001';
const GROUP = 'bbbbbbbb-0000-4000-8000-000000000002';

let llm;
let history;

beforeEach(() => {
    jest.useFakeTimers();
    llm = new EventEmitter();
    history = new InsightsHistory({ llm, timeoutMs: 90 * 1000 });
});

afterEach(() => {
    history.close();
    jest.useRealTimers();
});

const answer = (userId, requestId, data = { recommendations: [{ username: 'ana', score: 90 }] }) =>
    llm.emit(history.sessionIdFor(userId), { event: 'analytics_response', requestId, data });

describe('InsightsHistory — retention like the chat sessions', () => {
    test('kept for an hour after the last socket closes, then dropped (with its Python listener)', () => {
        const detach = history.attach(USER, () => {});
        history.start(USER, GROUP, { taskDescription: 'x', taskCategory: 'backend' });
        detach();

        jest.advanceTimersByTime(InsightsHistory.RETENTION_MS - 1);
        expect(history.entries(USER, GROUP)).toHaveLength(1);
        jest.advanceTimersByTime(1);
        expect(history.entries(USER, GROUP)).toEqual([]);
        expect(llm.listenerCount(history.sessionIdFor(USER))).toBe(0);
    });

    test('coming back within the hour keeps everything; another open tab keeps it too', () => {
        const detachFirst = history.attach(USER, () => {});
        const detachSecond = history.attach(USER, () => {});
        history.start(USER, GROUP, { taskDescription: 'x' });
        detachFirst();
        jest.advanceTimersByTime(2 * InsightsHistory.RETENTION_MS);
        expect(history.entries(USER, GROUP)).toHaveLength(1); // the second tab is still open

        detachSecond();
        jest.advanceTimersByTime(InsightsHistory.RETENTION_MS / 2);
        history.attach(USER, () => {}); // back before the hour is up
        jest.advanceTimersByTime(2 * InsightsHistory.RETENTION_MS);
        expect(history.entries(USER, GROUP)).toHaveLength(1);
    });

    test('a socket detached twice does not start a second countdown', () => {
        const detach = history.attach(USER, () => {});
        history.start(USER, GROUP, { taskDescription: 'x' });
        detach();
        jest.advanceTimersByTime(InsightsHistory.RETENTION_MS / 2);
        history.attach(USER, () => {});
        detach();
        jest.advanceTimersByTime(2 * InsightsHistory.RETENTION_MS);
        expect(history.entries(USER, GROUP)).toHaveLength(1);
    });

    test('an answer that arrives with no socket open is kept', () => {
        history.attach(USER, () => {})();
        const requestId = history.start(USER, GROUP, { taskDescription: 'x' });
        answer(USER, requestId);
        expect(history.entries(USER, GROUP)[0]).toMatchObject({ status: 'done', recommendations: [{ username: 'ana', score: 90 }] });
    });
});

describe('InsightsHistory — entries', () => {
    test('newest first, at most 10 per group; the oldest stop waiting for their answer', () => {
        const send = jest.fn();
        history.attach(USER, send);
        const ids = [];
        for (let i = 0; i < 12; i += 1) ids.push(history.start(USER, GROUP, { taskDescription: `task ${i}` }));

        const entries = history.entries(USER, GROUP);
        expect(entries.map((entry) => entry.taskDescription)).toEqual(
            Array.from({ length: 10 }, (_, i) => `task ${11 - i}`));
        send.mockClear();
        answer(USER, ids[0]); // dropped: nothing changes
        expect(send).not.toHaveBeenCalled();
        expect(jest.getTimerCount()).toBe(10); // one timeout per kept pending request
    });

    test('at most 20 groups per user: the least recently used one goes', () => {
        for (let i = 0; i < 21; i += 1) history.start(USER, `test-group-${i}`, { taskDescription: 'x' });
        expect(history.entries(USER, 'test-group-0')).toEqual([]);
        expect(history.entries(USER, 'test-group-1')).toHaveLength(1);

        history.start(USER, 'test-group-1', { taskDescription: 'again' }); // now the most recent
        history.start(USER, 'test-group-21', { taskDescription: 'x' });
        expect(history.entries(USER, 'test-group-1')).toHaveLength(2);
        expect(history.entries(USER, 'test-group-2')).toEqual([]);
    });

    test('long descriptions are cut and unknown categories read as general', () => {
        history.start(USER, GROUP, { taskDescription: 'a'.repeat(5000), taskCategory: '<script>' });
        const [entry] = history.entries(USER, GROUP);
        expect(entry.taskDescription).toHaveLength(2000);
        expect(entry.taskCategory).toBe('general');
    });

    test('ids and groups are matched case-insensitively', () => {
        const requestId = history.start(USER.toLowerCase(), GROUP.toUpperCase(), { taskDescription: 'x' });
        answer(USER, requestId);
        expect(history.entries(USER.toUpperCase(), GROUP)[0].status).toBe('done');
    });

    test('a timed-out request takes a late answer, but a second answer changes nothing', () => {
        const requestId = history.start(USER, GROUP, { taskDescription: 'x' });
        jest.advanceTimersByTime(90 * 1000);
        expect(history.entries(USER, GROUP)[0]).toMatchObject({ status: 'failed', error: { code: 'LLM_TIMEOUT' } });

        answer(USER, requestId);
        answer(USER, requestId, { recommendations: [{ username: 'other' }] });
        expect(history.entries(USER, GROUP)[0]).toMatchObject({ status: 'done', error: null, recommendations: [{ username: 'ana', score: 90 }] });
    });

    test('an error after the answer does not undo it; replies for unknown requests are ignored', () => {
        const requestId = history.start(USER, GROUP, { taskDescription: 'x' });
        answer(USER, requestId);
        llm.emit(history.sessionIdFor(USER), { event: 'error', requestId, error: { code: 'LLM_ERROR' } });
        llm.emit(history.sessionIdFor(USER), { event: 'analytics_response', requestId: 'nope', data: {} });
        llm.emit(history.sessionIdFor(USER), null);
        expect(history.entries(USER, GROUP)).toEqual([expect.objectContaining({ requestId, status: 'done' })]);
    });

    test('entries handed out are copies', () => {
        history.start(USER, GROUP, { taskDescription: 'x' });
        history.entries(USER, GROUP)[0].status = 'tampered';
        expect(history.entries(USER, GROUP)[0].status).toBe('pending');
    });
});
