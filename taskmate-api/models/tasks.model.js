const { execReadCommand, execWriteCommand } = require('../helpers/execQuery');
const { useTransaction } = require('../helpers/transaction');
const { TYPES } = require('tedious');
const { toLocalDate, DATE_ONLY_RE } = require('../helpers/localDate');
const nodesModel = require('./nodes.model');

// Tasks.datetime is SMALLDATETIME, but the value is sent as DATETIME and SQL Server converts it.
// tedious' SmallDateTime writer (useUTC: false) floors the day count after correcting with the
// 1900 offset, which JS rounds to whole minutes: in zones whose 1900 offset had seconds (Guatemala:
// -6:02:04) an exact local midnight was stored as the previous day. The DateTime writer uses the
// local calendar date, so 'YYYY-MM-DD' (00:00) keeps its day.
const DATETIME = TYPES.DateTime;

const addTask = async (taskData, options = {}) => {
    const { tid, gid, name, description, list, datetime, percentage } = taskData;
    const safeDescription = (description === undefined || description === null) ? '' : description;
    const query = `INSERT INTO dbo.Tasks (tid, gid, name, description, list, datetime, percentage)
                   VALUES (@tid, @gid, @name, @description, @list, @datetime, @percentage)`;
    const params = [
        { name: 'tid', type: TYPES.UniqueIdentifier, value: tid },
        { name: 'gid', type: TYPES.UniqueIdentifier, value: gid },
        { name: 'name', type: TYPES.NVarChar, value: name },
    { name: 'description', type: TYPES.NVarChar, value: safeDescription },
        { name: 'list', type: TYPES.NVarChar, value: list },
        { name: 'datetime', type: DATETIME, value: toLocalDate(datetime) },
        { name: 'percentage', type: TYPES.Int, value: percentage ?? 0 },
    ];
    return options.tx ? options.tx.write(query, params) : execWriteCommand(query, params);
};

const updateTask = async (taskData) => {
    const { tid, gid, name, description, list, datetime, percentage } = taskData;
    const safeDescription = (description === undefined || description === null) ? '' : description;
    const query = `UPDATE dbo.Tasks
                   SET gid=@gid, name=@name, description=@description, list=@list,
                       datetime=@datetime, percentage=@percentage
                   WHERE tid=@tid`;
    const params = [
        { name: 'tid', type: TYPES.UniqueIdentifier, value: tid },
        { name: 'gid', type: TYPES.UniqueIdentifier, value: gid },
        { name: 'name', type: TYPES.NVarChar, value: name },
    { name: 'description', type: TYPES.NVarChar, value: safeDescription },
        { name: 'list', type: TYPES.NVarChar, value: list },
        { name: 'datetime', type: DATETIME, value: toLocalDate(datetime) },
        { name: 'percentage', type: TYPES.Int, value: percentage ?? 0 },
    ];
    return execWriteCommand(query, params);
};

// The milestone editor sends a calendar day ('YYYY-MM-DD'): the task moves to that day and keeps
// its time (DATEDIFF counts day boundaries, so 10:00 on the 8th becomes 10:00 on the 7th). A
// date-time replaces the whole value.
const updateTaskFromNode = async (taskData) => {
    const { tid, name, description, date, percentage } = taskData;
    const safeDescription = (description === undefined || description === null) ? '' : description;
    const keepTime = typeof date === 'string' && DATE_ONLY_RE.test(date);
    const query = `UPDATE dbo.Tasks
                   SET name=@name, description=@description,
                       datetime = CASE WHEN @keepTime = 1 AND datetime IS NOT NULL
                                       THEN DATEADD(DAY, DATEDIFF(DAY, datetime, @datetime), datetime)
                                       ELSE @datetime END,
                       percentage = COALESCE(@percentage, percentage)
                   WHERE tid=@tid`;
    const params = [
        { name: 'tid', type: TYPES.UniqueIdentifier, value: tid },
        { name: 'name', type: TYPES.NVarChar, value: name },
    { name: 'description', type: TYPES.NVarChar, value: safeDescription },
        { name: 'datetime', type: DATETIME, value: toLocalDate(date) },
        { name: 'keepTime', type: TYPES.Bit, value: keepTime },
        { name: 'percentage', type: TYPES.Int, value: percentage ?? null },
    ];
    return execWriteCommand(query, params);
};

// TaskAnalytics is a history table: closing a fact never deletes it. `closed_at` is clamped to
// assigned_at so CK_TaskAnalytics_CompletedAt holds even if the two clocks disagree.
const CLOSE_PENDING_FACTS = (status, where) => `
    UPDATE ta
    SET success_status = '${status}',
        completed_at = c.closed_at,
        completion_time_hours = ${status === 'completed'
            ? 'CAST(DATEDIFF(SECOND, ta.assigned_at, c.closed_at) / 3600.0 AS DECIMAL(10,2))'
            : 'NULL'}
    FROM dbo.TaskAnalytics ta
    CROSS APPLY (SELECT CASE WHEN GETDATE() < ta.assigned_at THEN ta.assigned_at ELSE GETDATE() END AS closed_at) c
    WHERE ta.success_status = 'pending' AND ${where}`;

// GitHub branch links that the Tasks delete is about to cascade away, read first so the branch
// can be cleaned up after the commit. Only a branch of the repository the group is linked to
// right now counts (same rule as github.model findTaskByBranch).
// The first statement keeps a branch linked concurrently from slipping in before the cascade:
// UPDLOCK, HOLDLOCK on the key range of each of these tasks in PK_TaskBranches makes its insert
// wait, then fail on the FK, and createTaskBranch removes the ref it made. The range must be the
// one in the clustered PK, the index an INSERT takes its first key lock in, so the insert waits
// holding nothing. Left to the optimizer, the lock went through UQ_TaskBranches_Repo_Branch (via
// the repository join): the insert locked its new PK key, waited on that index, and the cascade
// then waited on the new key, a deadlock. Hence the forced seek, in a statement of its own that
// joins only Tasks, so no other join can skip it.
const readLinkedBranches = async (tx, where, params) => {
    await tx.read(
        `SELECT tb.tid
         FROM dbo.Tasks t
         INNER JOIN dbo.TaskBranches tb WITH (UPDLOCK, HOLDLOCK, FORCESEEK (PK_TaskBranches (tid))) ON tb.tid = t.tid
         WHERE ${where}`,
        params
    );
    const rows = await tx.read(
        `SELECT tb.tid, t.gid, tb.repo_id, tb.branch_name, tb.base_sha, i.account_login AS owner, r.name AS repo_name
         FROM dbo.TaskBranches tb
         INNER JOIN dbo.Tasks t ON t.tid = tb.tid
         INNER JOIN dbo.GroupRepositories gr ON gr.gid = t.gid AND gr.repo_id = tb.repo_id
         INNER JOIN dbo.GitHubRepositories r ON r.repo_id = tb.repo_id
         INNER JOIN dbo.GitHubInstallations i ON i.installation_id = r.installation_id
         WHERE ${where}
         ORDER BY tb.created_at, tb.tid`,
        params
    );
    return rows.map(r => ({
        tid: r.tid,
        gid: r.gid,
        repoId: Number(r.repo_id),
        owner: r.owner,
        repoName: r.repo_name,
        branchName: r.branch_name,
        baseSha: r.base_sha,
    }));
};

/**
 * completeTask(tid, {tx, source: 'manual' | 'github_pr'})
 *   → {status: 'completed' | 'already_completed' | 'not_found', task?, branch?}
 * Keeps the "move to Complete" semantics in one transaction: the Tasks row is locked
 * (UPDLOCK, HOLDLOCK) so two concurrent completions serialize and the loser sees
 * 'already_completed'. Complete gets percentage 100 and the task's created_at, pending
 * TaskAnalytics facts become 'completed', UserTask rows go away and TaskBranches is removed by
 * the FK cascade.
 * branch (only with 'completed'): the removed link {tid, gid, repoId, owner, repoName,
 * branchName, baseSha}, or null when the task had no branch in the group's linked repository.
 */
const completeTask = async (tid, options = {}) => {
    const { source = 'manual' } = options;
    if (!['manual', 'github_pr'].includes(source)) {
        throw new TypeError(`completeTask: invalid source "${source}"`);
    }
    return useTransaction(options, async (tx) => {
        const params = [{ name: 'tid', type: TYPES.UniqueIdentifier, value: tid }];
        const rows = await tx.read(
            `SELECT tid, gid, name, description, list, CONVERT(VARCHAR(16), datetime, 120) AS datetimeStr, percentage
             FROM dbo.Tasks WITH (UPDLOCK, HOLDLOCK) WHERE tid = @tid`,
            params
        );
        if (rows.length === 0) {
            const done = await tx.read('SELECT tid FROM dbo.Complete WHERE tid = @tid', params);
            return { status: done.length > 0 ? 'already_completed' : 'not_found' };
        }

        // A Complete row can already exist from the old two-request flow; refresh it instead of failing.
        await tx.write(
            `UPDATE c SET gid = t.gid, name = t.name, description = t.description, percentage = 100, datetime = t.datetime,
                          created_at = t.created_at, created_seq = t.created_seq
             FROM dbo.Complete c INNER JOIN dbo.Tasks t ON t.tid = c.tid
             WHERE c.tid = @tid;
             INSERT INTO dbo.Complete (tid, gid, name, description, percentage, datetime, created_at, created_seq)
             SELECT t.tid, t.gid, t.name, t.description, 100, t.datetime, t.created_at, t.created_seq
             FROM dbo.Tasks t
             WHERE t.tid = @tid AND NOT EXISTS (SELECT 1 FROM dbo.Complete c WHERE c.tid = @tid)`,
            params
        );
        await tx.write(CLOSE_PENDING_FACTS('completed', 'ta.tid = @tid'), params);
        await tx.write('DELETE FROM dbo.UserTask WHERE tid = @tid', params);
        const [branch = null] = await readLinkedBranches(tx, 'tb.tid = @tid', params);
        await tx.write('DELETE FROM dbo.Tasks WHERE tid = @tid', params);
        // The milestone imported from the task (same id) is done too.
        await nodesModel.followTaskProgress({ tid, gid: rows[0].gid, percentage: 100 }, { tx });

        return { status: 'completed', task: { ...rows[0], percentage: 100 }, branch };
    });
};

/**
 * trashTask(tid, {tx}) → {status: 'deleted' | 'not_found', task?, branch?}
 * The UI's "delete" (copy into DeleteTask, then remove the task) as one transaction: the task is
 * locked, archived in DeleteTask with its created_at (refreshing a row left by the old
 * two-request flow), its pending analytics facts marked 'failed', its assignments removed and the
 * Tasks row deleted (TaskBranches goes by cascade; `branch` is the removed link, as in
 * completeTask).
 */
const trashTask = async (tid, options = {}) => useTransaction(options, async (tx) => {
    const params = [{ name: 'tid', type: TYPES.UniqueIdentifier, value: tid }];
    const rows = await tx.read(
        `SELECT tid, gid, name, description, list, CONVERT(VARCHAR(16), datetime, 120) AS datetimeStr, percentage
         FROM dbo.Tasks WITH (UPDLOCK, HOLDLOCK) WHERE tid = @tid`,
        params
    );
    if (rows.length === 0) return { status: 'not_found' };

    await tx.write(
        `UPDATE d SET gid = t.gid, name = t.name, description = t.description, datetime = t.datetime,
                      percentage = ISNULL(t.percentage, 0), created_at = t.created_at, created_seq = t.created_seq
         FROM dbo.DeleteTask d INNER JOIN dbo.Tasks t ON t.tid = d.tid
         WHERE d.tid = @tid;
         INSERT INTO dbo.DeleteTask (tid, gid, name, description, datetime, percentage, created_at, created_seq)
         SELECT t.tid, t.gid, t.name, t.description, t.datetime, ISNULL(t.percentage, 0), t.created_at, t.created_seq
         FROM dbo.Tasks t
         WHERE t.tid = @tid AND NOT EXISTS (SELECT 1 FROM dbo.DeleteTask d WHERE d.tid = @tid)`,
        params
    );
    await tx.write(CLOSE_PENDING_FACTS('failed', 'ta.tid = @tid'), params);
    await tx.write('DELETE FROM dbo.UserTask WHERE tid = @tid', params);
    const [branch = null] = await readLinkedBranches(tx, 'tb.tid = @tid', params);
    await tx.write('DELETE FROM dbo.Tasks WHERE tid = @tid', params);

    return { status: 'deleted', task: rows[0], branch };
});

// Devuelve la fecha/hora como string exacto desde SQL (YYYY-MM-DD HH:mm). createdAt (migration 008)
// is a DATETIMEOFFSET, an absolute instant: it comes back as a Date and reaches the client as ISO UTC.
const TASK_COLUMNS = `tid, gid, name, description, list, CONVERT(VARCHAR(16), datetime, 120) AS datetimeStr, percentage,
                      created_at AS createdAt`;

const getTask = async (tid) => {
    const query = `SELECT ${TASK_COLUMNS} FROM dbo.Tasks WHERE tid=@tid`;
    const params = [{ name: 'tid', type: TYPES.UniqueIdentifier, value: tid }];
    return execReadCommand(query, params);
};

// Oldest first («Creation Date», the task list's default order); tid breaks ties.
const getTasksByGroupId = async (gid) => {
    const query = `SELECT ${TASK_COLUMNS} FROM dbo.Tasks WHERE gid=@gid ORDER BY created_at, created_seq`;
    const params = [{ name: 'gid', type: TYPES.UniqueIdentifier, value: gid }];
    return execReadCommand(query, params);
};

// Same cleanup as trashTask (without the DeleteTask copy) for every task of a list; the range lock keeps new tasks from
// slipping into the list between statements. → {rowCount: tasks deleted, branches: the removed branch links (see completeTask)}
const deleteTasksByList = async (gid, list, options = {}) => useTransaction(options, async (tx) => {
    const params = [
        { name: 'gid', type: TYPES.UniqueIdentifier, value: gid },
        { name: 'list', type: TYPES.NVarChar, value: list },
    ];
    await tx.read('SELECT tid FROM dbo.Tasks WITH (UPDLOCK, HOLDLOCK) WHERE gid = @gid AND list = @list', params);
    await tx.write(
        CLOSE_PENDING_FACTS('failed', 'ta.tid IN (SELECT tid FROM dbo.Tasks WHERE gid = @gid AND list = @list)'),
        params
    );
    await tx.write(
        `DELETE ut FROM dbo.UserTask ut INNER JOIN dbo.Tasks t ON t.tid = ut.tid
         WHERE t.gid = @gid AND t.list = @list`,
        params
    );
    const branches = await readLinkedBranches(tx, 't.gid = @gid AND t.list = @list', params);
    const rowCount = await tx.write('DELETE FROM dbo.Tasks WHERE gid = @gid AND list = @list', params);
    return { rowCount, branches };
});

module.exports = {
    addTask,
    updateTask,
    updateTaskFromNode,
    completeTask,
    trashTask,
    getTask,
    getTasksByGroupId,
    deleteTasksByList,
};