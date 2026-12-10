const { execReadCommand, execWriteCommand } = require('../helpers/execQuery');
const { useTransaction } = require('../helpers/transaction');
const { TYPES } = require('tedious');
const { toLocalDate } = require('../helpers/localDate');

const addNode = async (nodeData, options = {}) => {
    const { nid, gid, name, description, date, completed, percentage, x_pos, y_pos } = nodeData;
    const query = `INSERT INTO dbo.Nodes (nid, gid, name, description, date, completed, x_pos, y_pos, percentage)
                   VALUES (@nid, @gid, @name, @description, @date, @completed, @x_pos, @y_pos, @percentage)`;
    const params = [
        { name: 'nid', type: TYPES.UniqueIdentifier, value: nid },
        { name: 'gid', type: TYPES.UniqueIdentifier, value: gid },
        { name: 'name', type: TYPES.NVarChar, value: name },
        { name: 'description', type: TYPES.NVarChar, value: description },
        { name: 'date', type: TYPES.Date, value: toLocalDate(date) },
        { name: 'completed', type: TYPES.Bit, value: completed ?? false },
        { name: 'x_pos', type: TYPES.Float, value: x_pos },
        { name: 'y_pos', type: TYPES.Float, value: y_pos },
        { name: 'percentage', type: TYPES.Int, value: percentage ?? 0 },
    ];
    return options.tx ? options.tx.write(query, params) : execWriteCommand(query, params);
};

const updateNode = async (nodeData) => {
    const { nid, name, description, date } = nodeData;
    const query = `UPDATE dbo.Nodes SET name=@name, description=@description, date=@date WHERE nid=@nid`;
    const params = [
        { name: 'nid', type: TYPES.UniqueIdentifier, value: nid },
        { name: 'name', type: TYPES.NVarChar, value: name },
        { name: 'description', type: TYPES.NVarChar, value: description },
        { name: 'date', type: TYPES.Date, value: toLocalDate(date) },
    ];
    return execWriteCommand(query, params);
};

const updateNodeCoords = async (nodeData) => {
    const { nid, x_pos, y_pos } = nodeData;
    const query = `UPDATE dbo.Nodes SET x_pos=@x_pos, y_pos=@y_pos WHERE nid=@nid`;
    const params = [
        { name: 'nid', type: TYPES.UniqueIdentifier, value: nid },
        { name: 'x_pos', type: TYPES.Float, value: x_pos },
        { name: 'y_pos', type: TYPES.Float, value: y_pos },
    ];
    return execWriteCommand(query, params);
};

const updateNodeCompleted = async (nodeData) => {
    const { nid, completed } = nodeData;
    const query = `UPDATE dbo.Nodes SET completed=@completed WHERE nid=@nid`;
    const params = [
        { name: 'nid', type: TYPES.UniqueIdentifier, value: nid },
        { name: 'completed', type: TYPES.Bit, value: completed },
    ];
    return execWriteCommand(query, params);
};

// A milestone imported from a task (Flow's "Import Task") keeps the task's id, and both show the
// same progress. withTaskSync(change) is a batch that runs `change` on the group @gid and then
// gives each task the progress of its milestone, but only for the milestones that `change` moved,
// directly or along progressor edges (the triggers of migration 006): a pair already out of step
// from before is not resolved in favour of either side.
const withTaskSync = (change) => `
    DECLARE @before TABLE (nid UNIQUEIDENTIFIER PRIMARY KEY, percentage INT);
    INSERT INTO @before (nid, percentage) SELECT nid, percentage FROM dbo.Nodes WHERE gid = @gid;
    ${change};
    UPDATE t SET t.percentage = n.percentage
    FROM dbo.Tasks t
    INNER JOIN dbo.Nodes n ON n.nid = t.tid
    INNER JOIN @before b ON b.nid = n.nid
    WHERE n.percentage IS NOT NULL
      AND ISNULL(b.percentage, -1) <> n.percentage
      AND ISNULL(t.percentage, -1) <> n.percentage;`;

// The batch's row count adds up every statement, so these return nothing.
const updateNodePercentage = async (nodeData, options = {}) => useTransaction(options, async (tx) => {
    const { nid, percentage } = nodeData;
    const params = [
        { name: 'nid', type: TYPES.UniqueIdentifier, value: nid },
        { name: 'percentage', type: TYPES.Int, value: percentage },
    ];
    await tx.write(`DECLARE @gid UNIQUEIDENTIFIER = (SELECT gid FROM dbo.Nodes WHERE nid = @nid);
                    ${withTaskSync('UPDATE dbo.Nodes SET percentage=@percentage WHERE nid=@nid')}`, params);
});

// followTaskProgress({tid, gid, percentage}, {tx}): after a task's progress changes, the milestone
// imported from it takes the same progress (done at 100 %, as the card's input does) and the
// milestones that depend on it move as usual, with their tasks.
const followTaskProgress = async ({ tid, gid, percentage }, options = {}) => useTransaction(options, async (tx) => {
    const params = [
        { name: 'tid', type: TYPES.UniqueIdentifier, value: tid },
        { name: 'gid', type: TYPES.UniqueIdentifier, value: gid },
        { name: 'percentage', type: TYPES.Int, value: percentage },
    ];
    await tx.write(`IF NOT EXISTS (SELECT 1 FROM dbo.Nodes WHERE nid = @tid AND gid = @gid) RETURN;
                    ${withTaskSync(`UPDATE dbo.Nodes
                        SET percentage = @percentage, completed = CASE WHEN @percentage = 100 THEN 1 ELSE 0 END
                        WHERE nid = @tid
                          AND (ISNULL(percentage, -1) <> @percentage
                               OR completed <> CASE WHEN @percentage = 100 THEN 1 ELSE 0 END)`)}`, params);
});

// Edges first (FK), then the node, atomically. Returns the number of Nodes rows deleted.
const deleteNode = async (nid, options = {}) => useTransaction(options, async (tx) => {
    const params = [{ name: 'nid', type: TYPES.UniqueIdentifier, value: nid }];
    await tx.write('DELETE FROM dbo.Edges WHERE sourceId = @nid OR targetId = @nid', params);
    return tx.write('DELETE FROM dbo.Nodes WHERE nid = @nid', params);
});

const getNodesAndTasks = async (gid) => {
    const query = `
        SELECT name, nid AS id, date, description FROM dbo.Nodes WHERE gid=@gid
        UNION ALL
        SELECT name, tid AS id, datetime AS date, description FROM dbo.Tasks WHERE gid=@gid
    `;
    const params = [{ name: 'gid', type: TYPES.UniqueIdentifier, value: gid }];
    return execReadCommand(query, params);
};

const getNode = async (nid) => {
    const query = `SELECT nid, gid, name, description, date, completed, x_pos, y_pos, percentage FROM dbo.Nodes WHERE nid=@nid`;
    const params = [{ name: 'nid', type: TYPES.UniqueIdentifier, value: nid }];
    return execReadCommand(query, params);
};

const getNodesByGroupId = async (gid) => {
    const query = `SELECT nid, gid, name, description, date, completed, x_pos, y_pos, percentage FROM dbo.Nodes WHERE gid=@gid`;
    const params = [{ name: 'gid', type: TYPES.UniqueIdentifier, value: gid }];
    return execReadCommand(query, params);
};

// getNodeLayout(gid) → [{ name, y_pos, descriptionLength }] of the group's nodes (y grows downward): what
// decides how tall each card is drawn, so new nodes can go below all of them, and their names, so a
// plan reuses a milestone the group already has instead of creating a second one with its name.
// Inside a transaction the range lock makes a concurrent caller for the same group wait for the
// commit, so two plans saved at once do not both take the same free row.
const getNodeLayout = async (gid, options = {}) => {
    const query = `SELECT name, y_pos, LEN(description) AS descriptionLength
                   FROM dbo.Nodes WITH (UPDLOCK, HOLDLOCK) WHERE gid=@gid`;
    const params = [{ name: 'gid', type: TYPES.UniqueIdentifier, value: gid }];
    return options.tx ? options.tx.read(query, params) : execReadCommand(query, params);
};

module.exports = {
    addNode,
    updateNode,
    updateNodeCoords,
    updateNodeCompleted,
    updateNodePercentage,
    followTaskProgress,
    withTaskSync,
    deleteNode,
    getNodesAndTasks,
    getNode,
    getNodesByGroupId,
    getNodeLayout,
};