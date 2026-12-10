jest.mock('../../models/github.model', () => ({ getGroupRepository: jest.fn() }));

const snapshotService = require('../../services/github/repoSnapshot');
const { useFakeGitHub, tokenRoute, REPO } = require('./helpers/fakeGitHub');

const { redactSecrets, isExcludedPath, buildRepoSnapshot, buildExisting, SNAPSHOT_BUDGET, EXISTING_BUDGET } = snapshotService;
const b64 = (text) => Buffer.from(text).toString('base64');
const file = (path, content) => ({ body: { type: 'file', path, size: Buffer.byteLength(content), encoding: 'base64', content: b64(content), html_url: `https://github.com/octo/demo/blob/main/${path}` } });

describe('redactSecrets', () => {
    test.each([
        ['token ghp_abcdefghijklmnopqrstuvwxyz0123456789 here', 'ghp_'],
        ['gho_ABCDEFGHIJKLMNOPQRSTUVWX1234', 'gho_'],
        ['github_pat_11ABCDEFG0123456789_abcdefghijklmnopqrstuvwxyz', 'github_pat_'],
        ['aws AKIAIOSFODNN7EXAMPLE key', 'AKIAIOSFODNN7EXAMPLE'],
        ['-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\n-----END RSA PRIVATE KEY-----', 'MIIEowIBAAKCAQEA'],
        ['-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAA (truncated', 'b3BlbnNzaC1rZXktdjEAAAAA'],
        ['DB_PASSWORD=SuperSecret123', 'SuperSecret123'],
        ['"apiKey": "abcd1234efgh"', 'abcd1234efgh'],
        ['client_secret: s3cr3tvalue', 's3cr3tvalue'],
        ['GROQ_API_KEY=gsk_abcdefghijklmnopqrstuvwxyz012345', 'gsk_abcdefghijklmnopqrstuvwxyz012345'],
        ['mssql://sa:P4ssw0rd@db:1433/app', 'P4ssw0rd'],
        ['slack xoxb-1234567890-abcdefghij', 'xoxb-1234567890'],
    ])('redacts %j', (input, secret) => {
        const out = redactSecrets(input);
        expect(out).toContain('[REDACTED]');
        expect(out).not.toContain(secret);
    });

    test('keeps ordinary text', () => {
        expect(redactSecrets('Run npm test to execute the suite.')).toBe('Run npm test to execute the suite.');
        expect(redactSecrets('dependencies: jsonwebtoken, bcryptjs')).toBe('dependencies: jsonwebtoken, bcryptjs');
    });

    test.each([
        ['curl -H "Authorization: Bearer abc.def-ghi_123" https://api.example.com', 'curl -H "Authorization: Bearer [REDACTED]" https://api.example.com'],
        ['Authorization: Basic dXNlcjpwYXNzd29yZA==', 'Authorization: Basic [REDACTED]'],
        ['> authorization: token 0123456789abcdef0123', '> authorization: token [REDACTED]'],
        ['{"Authorization": "Bearer xyz123456"}', '{"Authorization": "Bearer [REDACTED]"}'],
        ["headers: { 'authorization': 'Basic Zm9vOmJhcg==' }", "headers: { 'authorization': 'Basic [REDACTED]' }"],
        ['Proxy-Authorization: Basic Zm9vOmJhcg==', 'Proxy-Authorization: Basic [REDACTED]'],
        ['AUTHORIZATION=Bearer s3cr3t', 'AUTHORIZATION=Bearer [REDACTED]'],
    ])('redacts the credentials of an Authorization header: %j', (input, expected) => {
        expect(redactSecrets(input)).toBe(expected);
    });

    test('a secret\'s name or an Authorization scheme at the end of a line does not redact the next line', () => {
        const text = 'Enter password:\nnext step runs\ncredentials =\n  user: ana\nAuthorization: Bearer\nsomething here';
        expect(redactSecrets(text)).toBe(text);
        // Spaces and tabs on the same line are still separators.
        expect(redactSecrets('password:\thunter22\nAuthorization:\tBearer\tabc123\nnext')).toBe('password:\t[REDACTED]\nAuthorization:\tBearer\t[REDACTED]\nnext');
    });

    test.each([
        ['curl -H "Authorization: Bearer $GITHUB_TOKEN" https://api.github.com'],
        ['Authorization: Bearer ${{ secrets.DEPLOY_TOKEN }}'],
        ['headers: { Authorization: `Bearer ${token}` }'],
        ['The Authorization header is required.'],
        ['Use Bearer tokens for authorization.'],
    ])('leaves variable references and prose readable: %j', (input) => {
        expect(redactSecrets(input)).toBe(input);
    });
});

describe('isExcludedPath', () => {
    test.each([
        'node_modules/a/index.js', 'dist/app.js', 'build/x.js', 'vendor/lib.php', '.git/config', 'web/node_modules/y.js',
        'package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', 'poetry.lock', '.env', '.env.local', 'config/.env.production',
        'certs/server.pem', 'keys/app.key', 'id_rsa', 'assets/logo.png', 'fonts/a.woff2', 'app.min.js', 'secrets.json',
    ])('excludes %s', (path) => expect(isExcludedPath(path)).toBe(true));

    test.each(['src/index.js', 'README.md', 'package.json', 'docs/env.md', 'src/environment.ts', 'Dockerfile'])('keeps %s', (path) => {
        expect(isExcludedPath(path)).toBe(false);
    });
});

describe('buildRepoSnapshot', () => {
    const bigTree = [
        ...Array.from({ length: 4000 }, (_, i) => ({ path: `src/module${i}/component${i}/very/deep/file${i}.js`, type: 'blob', size: 10 })),
        { path: 'package.json', type: 'blob', size: 300 },
        { path: 'src/secret-config.js', type: 'blob', size: 30 },
        { path: '.env', type: 'blob', size: 30 },
        { path: 'node_modules/x/index.js', type: 'blob', size: 5 },
        { path: 'src', type: 'tree' },
    ];
    const routes = () => ({
        'POST /app/installations/77/access_tokens': tokenRoute('ghs_snap'),
        'GET /repos/octo/demo': { body: { description: 'Demo app with key AKIAIOSFODNN7EXAMPLE', language: 'JavaScript', default_branch: 'main' } },
        'GET /repos/octo/demo/commits': (call) => (call.query.per_page === '1'
            ? { body: [{ sha: 'c'.repeat(40), commit: { tree: { sha: 't'.repeat(40) } } }] }
            : { body: Array.from({ length: 10 }, (_, i) => ({ sha: `${i}abcdef0123456789`, commit: { message: `feat: step ${i}\n\nlong body ${'x'.repeat(500)}`, author: { date: '2026-09-01T00:00:00Z' } } })) }),
        [`GET /repos/octo/demo/git/trees/${'t'.repeat(40)}`]: { body: { truncated: false, tree: bigTree } },
        'GET /repos/octo/demo/readme': file('README.md', `# Demo\n${'Lorem ipsum dolor sit amet. '.repeat(400)}\nGROQ_API_KEY=gsk_abcdefghijklmnopqrstuvwxyz012345`),
        'GET /repos/octo/demo/contents/package.json': file('package.json', JSON.stringify({ name: 'demo', dependencies: { express: '^4', jsonwebtoken: '^9' }, devDependencies: { jest: '^30' }, scripts: { test: 'jest', start: 'node .' } })),
        'GET /repos/octo/demo/issues': { body: [{ number: 1, title: 'Bug in login' }, { number: 2, title: 'A PR', pull_request: {} }] },
    });

    test('stays within the budget, redacts, excludes and never reads source files', async () => {
        const fetchImpl = useFakeGitHub(routes());
        const snapshot = await buildRepoSnapshot({ ...REPO });
        expect(JSON.stringify(snapshot).length).toBeLessThanOrEqual(SNAPSHOT_BUDGET);
        expect(snapshot.repo).toEqual({ fullName: 'octo/demo', defaultBranch: 'main', description: 'Demo app with key [REDACTED]', language: 'JavaScript' });
        expect(snapshot.tree[0]).toBe('package.json');
        expect(snapshot.tree).not.toContain('.env');
        expect(snapshot.tree.some((p) => p.includes('node_modules'))).toBe(false);
        expect(snapshot.readme.length).toBeLessThanOrEqual(1500);
        expect(snapshot.readme.startsWith('# Demo')).toBe(true);
        expect(snapshot.manifests).toEqual([{
            path: 'package.json',
            excerpt: 'name: demo\ndependencies: express, jsonwebtoken\ndevDependencies: jest\nscripts: test, start',
        }]);
        expect(snapshot.commits).toHaveLength(10);
        expect(snapshot.commits[0]).toEqual({ sha7: '0abcdef', message: 'feat: step 0', date: '2026-09-01T00:00:00Z' });
        expect(snapshot.issues).toEqual([{ number: 1, title: 'Bug in login' }]);

        const contentReads = fetchImpl.calls.filter((c) => c.path.includes('/contents/')).map((c) => c.path);
        expect(contentReads).toEqual(['/repos/octo/demo/contents/package.json']);
        const issuesMint = fetchImpl.calls.find((c) => c.path.endsWith('/access_tokens') && c.body.permissions.issues);
        expect(issuesMint.body.permissions).toEqual({ contents: 'read', issues: 'read' });
    });

    test.each([
        ['empty repository', { 'GET /repos/octo/demo/commits': { status: 409, body: { message: 'Git Repository is empty.' } } }, 'REPO_EMPTY'],
        ['repository no longer accessible', { 'GET /repos/octo/demo': { status: 404 } }, 'REPO_NOT_ACCESSIBLE'],
        ['tree unavailable', { [`GET /repos/octo/demo/git/trees/${'t'.repeat(40)}`]: { status: 404 } }, 'REPO_NOT_ACCESSIBLE'],
    ])('%s → the snapshot fails with %s (no plan on an empty snapshot)', async (_label, overrides, code) => {
        useFakeGitHub({ ...routes(), ...overrides });
        await expect(buildRepoSnapshot({ ...REPO })).rejects.toMatchObject({ code });
    });

    test('GitHub App not configured → GITHUB_NOT_CONFIGURED propagates', async () => {
        useFakeGitHub(routes());
        const { githubApp } = require('../../services/github/githubApp');
        githubApp.options = { appId: '1', privateKey: 'bm90LWEta2V5' };
        await expect(buildRepoSnapshot({ ...REPO })).rejects.toMatchObject({ code: 'GITHUB_NOT_CONFIGURED' });
    });

    test('optional sections degrade: no README and no Issues permission', async () => {
        useFakeGitHub({
            ...routes(),
            'GET /repos/octo/demo/readme': { status: 404 },
            'POST /app/installations/77/access_tokens': (call) => (call.body.permissions.issues
                ? { status: 422, body: { message: 'The permissions requested are not granted to this installation.' } }
                : tokenRoute('ghs_snap')(call)),
        });
        const snapshot = await buildRepoSnapshot({ ...REPO });
        expect(snapshot.readme).toBe('');
        expect(snapshot.issues).toEqual([]);
        expect(snapshot.tree.length).toBeGreaterThan(0);
    });

    test('a GitHub rate limit aborts the snapshot', async () => {
        useFakeGitHub({ ...routes(), 'GET /repos/octo/demo': { status: 429, headers: { 'retry-after': '10' } } });
        await expect(buildRepoSnapshot({ ...REPO })).rejects.toMatchObject({ code: 'GITHUB_RATE_LIMITED' });
    });
});

describe('buildExisting', () => {
    test('caps existing tasks/milestones to the budget', () => {
        const tasks = Array.from({ length: 200 }, (_, i) => ({ name: `Task number ${i} with a long name`, list: 'To Do', percentage: 10 }));
        const nodes = Array.from({ length: 30 }, (_, i) => ({ name: `M${i}`, date: new Date('2026-10-01T00:00:00Z'), completed: i % 2 === 0 }));
        const existing = buildExisting(tasks, nodes);
        expect(JSON.stringify(existing).length).toBeLessThanOrEqual(EXISTING_BUDGET);
        expect(existing.tasks[0]).toEqual({ name: 'Task number 0 with a long name', list: 'To Do', percentage: 10 });
        expect(existing.milestones.length).toBeLessThanOrEqual(15);
    });

    // The chat answered «Not specified» when asked when a task was due: the dates never reached it.
    test('gives each task its due date as the task list shows it', () => {
        const existing = buildExisting([
            { name: 'Login page', list: 'To Do', percentage: 40, datetimeStr: '2026-12-08 10:30' },
            { name: 'Deploy', list: 'Doing', percentage: 0, datetimeStr: '2026-12-09 00:00' },
            { name: 'No date', list: 'To Do', percentage: 0, datetimeStr: null },
        ], []);
        expect(existing.tasks).toEqual([
            { name: 'Login page', list: 'To Do', percentage: 40, due: '2026-12-08 10:30' },
            { name: 'Deploy', list: 'Doing', percentage: 0, due: '2026-12-09' },
            { name: 'No date', list: 'To Do', percentage: 0 },
        ]);
    });

    test('a milestone keeps its calendar day east of UTC', () => {
        const original = process.env.TZ;
        process.env.TZ = 'Asia/Tokyo';
        try {
            // Nodes.date (DATE) is read as local midnight; toISOString gave 2026-12-14 here.
            const existing = buildExisting([], [{ name: 'MVP', date: new Date(2026, 11, 15), completed: false }]);
            expect(existing.milestones[0].date).toBe('2026-12-15');
        } finally {
            if (original === undefined) delete process.env.TZ;
            else process.env.TZ = original;
        }
    });
});
