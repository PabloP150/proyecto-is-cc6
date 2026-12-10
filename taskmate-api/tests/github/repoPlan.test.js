const { sanitizePlan, planToText, localToday } = require('../../services/github/repoPlan');

const TODAY = '2026-09-11';
const valid = () => ({
    summary: 'Resumen <b>corto</b>',
    milestones: [{ key: 'm1', name: 'MVP', description: 'Primera versión', target_date: '2026-10-01' }],
    tasks: [
        { name: 'Login page', description: 'Form', milestone_key: 'm1', due_date: '2026-09-20', category: 'frontend' },
        { name: 'API auth', description: 'JWT', milestone_key: null, due_date: '2026-09-25', category: 'backend' },
    ],
});

test('keeps a valid plan and strips markup', () => {
    const plan = sanitizePlan(valid(), { today: TODAY });
    expect(plan.summary).toBe('Resumen corto');
    expect(plan.milestones).toEqual([{ key: 'm1', name: 'MVP', description: 'Primera versión', target_date: '2026-10-01' }]);
    expect(plan.tasks).toHaveLength(2);
});

test('enforces counts (12 tasks, 5 milestones) and lengths', () => {
    const raw = {
        summary: 'x'.repeat(2000),
        milestones: Array.from({ length: 9 }, (_, i) => ({ key: `m${i}`, name: `Milestone ${i}`, target_date: '2026-12-01' })),
        tasks: Array.from({ length: 30 }, (_, i) => ({ name: `Task ${i} ${'y'.repeat(40)}`, description: 'd'.repeat(3000), due_date: '2026-12-01', category: 'testing' })),
    };
    const plan = sanitizePlan(raw, { today: TODAY });
    expect(plan.summary).toHaveLength(600);
    expect(plan.milestones).toHaveLength(5);
    expect(plan.tasks).toHaveLength(12);
    plan.tasks.forEach((t) => {
        expect(t.name.length).toBeLessThanOrEqual(25);
        expect(t.description.length).toBeLessThanOrEqual(1000);
    });
});

test('dates: invalid → dropped, past → today', () => {
    const raw = valid();
    raw.tasks[0].due_date = '2026-02-30';
    raw.tasks[1].due_date = '2020-01-01';
    raw.milestones[0].target_date = '01/10/2026';
    const plan = sanitizePlan(raw, { today: TODAY });
    expect(plan.milestones).toEqual([]);
    expect(plan.tasks).toEqual([expect.objectContaining({ name: 'API auth', due_date: TODAY, milestone_key: null })]);
});

test('unknown category → general; unknown milestone_key → null', () => {
    const raw = valid();
    raw.tasks[0].category = 'devops';
    raw.tasks[0].milestone_key = 'zzz';
    const plan = sanitizePlan(raw, { today: TODAY });
    expect(plan.tasks[0]).toMatchObject({ category: 'general', milestone_key: null });
});

test('dedupes against existing task names (case/accent-insensitive) and within the plan', () => {
    const raw = valid();
    raw.tasks.push({ name: 'login PAGE', due_date: '2026-09-30', category: 'frontend' });
    raw.tasks.push({ name: 'Añadir tests', due_date: '2026-09-30', category: 'testing' });
    const plan = sanitizePlan(raw, { today: TODAY, existingTaskNames: ['API AUTH', 'Anadir tests'] });
    expect(plan.tasks.map((t) => t.name)).toEqual(['Login page']);
});

test('nothing usable → LLM_INVALID_OUTPUT', () => {
    expect(() => sanitizePlan(null)).toThrow(expect.objectContaining({ code: 'LLM_INVALID_OUTPUT' }));
    expect(() => sanitizePlan({ tasks: [{ name: '' }] }, { today: TODAY })).toThrow(expect.objectContaining({ code: 'LLM_INVALID_OUTPUT' }));
    expect(() => sanitizePlan([], { today: TODAY })).toThrow(expect.objectContaining({ code: 'LLM_INVALID_OUTPUT' }));
});

test('a proposed milestone the group already has is marked existing, with its stored name and date', () => {
    const raw = valid();
    raw.milestones.push({ key: 'm2', name: 'beta ', target_date: '2026-11-30' });
    raw.tasks.push({ name: 'E2E', milestone_key: 'm2', due_date: '2026-10-20', category: 'testing' });
    const plan = sanitizePlan(raw, {
        today: TODAY,
        existingMilestones: [{ name: 'Beta', date: new Date(2026, 9, 15) }, { name: 'Ópera', date: '2026-10-01' }, null, { name: '' }],
    });
    expect(plan.milestones).toEqual([
        { key: 'm1', name: 'MVP', description: 'Primera versión', target_date: '2026-10-01' },
        { key: 'm2', name: 'Beta', description: '', target_date: '2026-10-15', existing: true },
    ]);
    // Due by its milestone's (stored) date.
    expect(plan.tasks.find((t) => t.name === 'E2E').due_date).toBe('2026-10-15');
    // Accents count, as in the database: «Opera» is not «Ópera».
    raw.milestones = [{ key: 'm3', name: 'Opera', target_date: '2026-10-05' }];
    expect(sanitizePlan(raw, { today: TODAY, existingMilestones: [{ name: 'Ópera', date: '2026-10-01' }] }).milestones[0]).not.toHaveProperty('existing');
});

test('only tasks the group has and milestones it has → REPO_PLAN_NOTHING_NEW (an empty plan is not offered)', () => {
    const raw = valid();
    expect(() => sanitizePlan(raw, { today: TODAY, existingTaskNames: ['Login page', 'API auth'], existingMilestones: [{ name: 'MVP', date: '2026-10-01' }] }))
        .toThrow(expect.objectContaining({ code: 'REPO_PLAN_NOTHING_NEW' }));
    // A new milestone alone is still something to confirm.
    raw.milestones.push({ key: 'm2', name: 'Beta', target_date: '2026-11-01' });
    const plan = sanitizePlan(raw, { today: TODAY, existingTaskNames: ['Login page', 'API auth'], existingMilestones: [{ name: 'MVP', date: '2026-10-01' }] });
    expect(plan.tasks).toEqual([]);
    expect(plan.milestones.map((m) => [m.name, Boolean(m.existing)])).toEqual([['Beta', false]]);
});

test('an existing milestone without tasks in the plan is left out (it would add nothing)', () => {
    const raw = valid();
    raw.milestones.push({ key: 'm2', name: 'Alpha', target_date: '2026-11-01' });
    const plan = sanitizePlan(raw, { today: TODAY, existingMilestones: [{ name: 'Alpha', date: '2026-11-01' }, { name: 'MVP', date: '2026-10-01' }] });
    expect(plan.milestones.map((m) => m.name)).toEqual(['MVP']);
    expect(plan.tasks.map((t) => t.milestone_key)).toEqual(['m1', null]);
});

test('a task is never due after its milestone; an overdue existing milestone leaves it due today', () => {
    const raw = valid();
    raw.tasks[0].due_date = '2026-10-16';
    expect(sanitizePlan(raw, { today: TODAY }).tasks[0].due_date).toBe('2026-10-01');
    raw.milestones[0].name = 'Old';
    const plan = sanitizePlan(raw, { today: TODAY, existingMilestones: [{ name: 'Old', date: '2026-08-01' }] });
    expect(plan.milestones[0]).toMatchObject({ existing: true, target_date: '2026-08-01' });
    expect(plan.tasks[0].due_date).toBe(TODAY);
});

test('planToText is plain text', () => {
    const text = planToText(sanitizePlan(valid(), { today: TODAY }), 'Mi proyecto');
    expect(text).toContain('Proposed plan for "Mi proyecto"');
    expect(text).toContain('- Login page [frontend] - 2026-09-20');
    expect(text).not.toMatch(/[<>*#]/);
});

test('localToday formats YYYY-MM-DD in local time', () => {
    expect(localToday(new Date(2026, 0, 5, 23, 59))).toBe('2026-01-05');
});
