// The AI answers of the analytics panel (task assignment recommendations), kept per user and group
// like the AI Bot chat keeps its conversation (SessionManager/UserSession): in memory, until an hour
// after the user's last /insights socket closes. Leaving the tab or reloading loses nothing, and an
// answer that arrives while no tab is open is waiting when the user comes back.
// Server → client: {event: 'analytics_history', groupId (lowercase), entries}, newest entry first,
// to every open /insights socket of the user (each page shows only its own group).
const { v4: uuidv4 } = require('uuid');

const RETENTION_MS = 60 * 60 * 1000; // same as the chat's SessionManager
const MAX_ENTRIES_PER_GROUP = 10;
const MAX_GROUPS_PER_USER = 20;
const MAX_DESCRIPTION_CHARS = 2000;
const CATEGORIES = new Set(['frontend', 'backend', 'database', 'testing', 'general']);

const keyOf = (id) => String(id).toLowerCase();
const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

// Python answers {event: 'analytics_error', error: '...', code?}; LLMService.failInflight sends
// {event: 'error', error: {code, message}}. Only the code is kept: the page has its own wording.
const failureCode = (response) => {
    const error = response.error;
    const code = (isPlainObject(error) && error.code) || response.code;
    return typeof code === 'string' && code ? code : 'LLM_ERROR';
};

class InsightsHistory {
    constructor({ llm, timeoutMs, retentionMs = RETENTION_MS }) {
        this.llm = llm;
        this.timeoutMs = timeoutMs;
        this.retentionMs = retentionMs;
        // userKey → {sockets: Set(send), groups: Map(groupKey → entries, newest first; least recently
        // used group first), live: Map(requestId → {groupKey, entry, timer}), listener, retentionTimer}
        this.users = new Map();
    }

    // Python routes its replies by sessionId: one per user, so a reply finds the history even when
    // the tab that asked is gone.
    sessionIdFor(userId) {
        return `insights:${keyOf(userId)}`;
    }

    userState(userId) {
        const key = keyOf(userId);
        let state = this.users.get(key);
        if (!state) {
            state = { sockets: new Set(), groups: new Map(), live: new Map(), retentionTimer: null };
            state.listener = (response) => this.handleReply(key, response);
            this.llm.on(this.sessionIdFor(key), state.listener);
            this.users.set(key, state);
        }
        return state;
    }

    // `send(message)` reaches one open /insights socket; returns the function that detaches it.
    attach(userId, send) {
        const key = keyOf(userId);
        const state = this.userState(key);
        clearTimeout(state.retentionTimer);
        state.retentionTimer = null;
        state.sockets.add(send);
        let attached = true;
        return () => {
            if (!attached) return;
            attached = false;
            state.sockets.delete(send);
            if (state.sockets.size > 0 || this.users.get(key) !== state) return;
            state.retentionTimer = setTimeout(() => this.drop(key), this.retentionMs);
            if (state.retentionTimer.unref) state.retentionTimer.unref();
        };
    }

    drop(key) {
        const state = this.users.get(key);
        if (!state || state.sockets.size > 0) return;
        clearTimeout(state.retentionTimer);
        for (const { timer } of state.live.values()) clearTimeout(timer);
        this.llm.removeListener(this.sessionIdFor(key), state.listener);
        this.users.delete(key);
    }

    entries(userId, groupId) {
        const state = this.users.get(keyOf(userId));
        const list = state && state.groups.get(keyOf(groupId));
        return list ? list.map((entry) => ({ ...entry })) : [];
    }

    // Records a request about to go to Python and returns the requestId to send it with (the
    // server's own: client ids could clash across tabs and users).
    start(userId, groupId, { taskDescription, taskCategory }) {
        const key = keyOf(userId);
        const state = this.userState(key);
        const groupKey = keyOf(groupId);
        const entry = {
            requestId: uuidv4(),
            taskDescription: String(taskDescription ?? '').slice(0, MAX_DESCRIPTION_CHARS),
            taskCategory: CATEGORIES.has(taskCategory) ? taskCategory : 'general',
            status: 'pending',
            recommendations: [],
            suggestedPlan: null,
            error: null,
            createdAt: new Date().toISOString(),
        };

        const list = state.groups.get(groupKey) || [];
        state.groups.delete(groupKey); // re-inserted last: the most recently used group
        list.unshift(entry);
        for (const old of list.splice(MAX_ENTRIES_PER_GROUP)) this.forget(state, old.requestId);
        state.groups.set(groupKey, list);
        while (state.groups.size > MAX_GROUPS_PER_USER) {
            const [oldestKey, oldest] = state.groups.entries().next().value;
            state.groups.delete(oldestKey);
            for (const old of oldest) this.forget(state, old.requestId);
        }

        const timer = setTimeout(() => this.fail(key, entry.requestId, 'LLM_TIMEOUT'), this.timeoutMs);
        if (timer.unref) timer.unref();
        state.live.set(entry.requestId, { groupKey, entry, timer });
        this.broadcast(state, groupKey);
        return entry.requestId;
    }

    // A pending request that will get no answer (Python unreachable, timeout).
    fail(userId, requestId, code) {
        this.settle(keyOf(userId), requestId, { event: 'analytics_error', code });
    }

    handleReply(key, response) {
        if (isPlainObject(response)) this.settle(key, response.requestId, response);
    }

    settle(key, requestId, response) {
        const state = this.users.get(key);
        const live = state && state.live.get(requestId);
        if (!live) return;
        const { entry } = live;

        let outcome;
        if (response.event === 'analytics_response') {
            // A late answer still replaces a timeout; a second answer changes nothing.
            if (entry.status === 'done') return;
            const data = isPlainObject(response.data) ? response.data : {};
            outcome = data.success === false
                ? { status: 'failed', error: { code: 'ANALYTICS_ERROR' } }
                : {
                    status: 'done',
                    recommendations: Array.isArray(data.recommendations) ? data.recommendations : [],
                    suggestedPlan: isPlainObject(data.suggested_plan) ? data.suggested_plan : null,
                    error: null,
                };
        } else {
            if (entry.status !== 'pending') return;
            outcome = { status: 'failed', error: { code: failureCode(response) } };
        }

        clearTimeout(live.timer);
        live.timer = null;
        Object.assign(entry, outcome);
        this.broadcast(state, live.groupKey);
    }

    forget(state, requestId) {
        const live = state.live.get(requestId);
        if (!live) return;
        clearTimeout(live.timer);
        state.live.delete(requestId);
    }

    broadcast(state, groupKey) {
        const list = state.groups.get(groupKey) || [];
        const message = { event: 'analytics_history', groupId: groupKey, entries: list.map((entry) => ({ ...entry })) };
        for (const send of state.sockets) send(message);
    }

    close() {
        for (const [key, state] of this.users) {
            state.sockets.clear();
            this.drop(key);
        }
    }
}

InsightsHistory.RETENTION_MS = RETENTION_MS;
InsightsHistory.MAX_ENTRIES_PER_GROUP = MAX_ENTRIES_PER_GROUP;
InsightsHistory.MAX_GROUPS_PER_USER = MAX_GROUPS_PER_USER;

module.exports = InsightsHistory;
