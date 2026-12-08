import { ThemeProvider } from '@mui/material/styles';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { cancelRun, dispatchPipeline, getJobAnnotations, getJobLog, getRun, listRuns, listWorkflows, rerunFailed } from '../../../../api/github';
import theme from '../../../../theme/theme';
import { RealtimeContext } from '../../../realtime/RealtimeContext';
import RunList from '../RunList';

jest.mock('../../../../api/github', () => ({
  listRuns: jest.fn(),
  listWorkflows: jest.fn(),
  getRun: jest.fn(),
  getJobLog: jest.fn(),
  getJobAnnotations: jest.fn(),
  dispatchPipeline: jest.fn(),
  rerunFailed: jest.fn(),
  cancelRun: jest.fn(),
}));

const run = (id, extra = {}) => ({
  id,
  name: 'TaskMate CI/CD',
  title: `Commit ${id}`,
  isTaskmate: true,
  event: 'push',
  status: 'completed',
  conclusion: 'success',
  branch: 'main',
  shortSha: 'aaaaaaa',
  runNumber: id,
  createdAt: '2026-10-09T10:00:00Z',
  durationMs: 60000,
  htmlUrl: `https://github.com/acme/app/actions/runs/${id}`,
  ...extra,
});

const failedJob = {
  id: 11,
  name: 'CI (Node.js)',
  status: 'completed',
  conclusion: 'failure',
  durationMs: 30000,
  steps: [{ number: 1, name: 'Análisis estático', status: 'completed', conclusion: 'failure', durationMs: 4000 }],
};

const listeners = new Set();
const realtime = (connected) => ({
  connected,
  subscribe: (fn) => {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
});
const emit = (message) => act(() => listeners.forEach((fn) => fn(message)));

const listTree = ({ isAdmin = false, connected = true, canRun = true, epoch = 0 } = {}) => (
  <ThemeProvider theme={theme}>
    <RealtimeContext.Provider value={{ ...realtime(connected), epoch }}>
      <RunList gid="G1" isAdmin={isAdmin} canRun={canRun} defaultBranch="main" />
    </RealtimeContext.Provider>
  </ThemeProvider>
);
const renderList = (options) => render(listTree(options));

beforeEach(() => {
  listeners.clear();
  listWorkflows.mockReset().mockResolvedValue([]);
  listRuns.mockReset().mockResolvedValue({ runs: [run(1, { conclusion: 'failure' })], totalCount: 1, page: 1 });
  getRun.mockReset().mockResolvedValue({ run: run(1, { conclusion: 'failure' }), jobs: [failedJob] });
  getJobAnnotations.mockReset().mockResolvedValue([
    { path: 'src/a.js', startLine: 3, endLine: 3, level: 'failure', title: 'no-undef', message: "'x' is not defined" },
  ]);
  getJobLog.mockReset().mockResolvedValue({
    jobId: 11,
    lines: ['##[group]Run npm run lint', '/src/a.js', '  3:7  error  x is not defined', '##[endgroup]', 'otra línea', '##[error]Process completed with exit code 1.'],
    errors: ['Process completed with exit code 1.'],
    truncated: true,
  });
  dispatchPipeline.mockReset().mockResolvedValue({ dispatched: true, ref: 'main' });
  rerunFailed.mockReset().mockResolvedValue({ rerun: true });
  cancelRun.mockReset().mockResolvedValue({ cancelled: true });
});

afterEach(() => {
  jest.useRealTimers();
});

describe('run controls', () => {
  test('a failed run shows its annotations and can be re-run', async () => {
    renderList();
    fireEvent.click(await screen.findByRole('button', { name: /Commit 1/ }));
    const annotations = await screen.findByRole('list', { name: 'Errors and warnings' });
    expect(within(annotations).getByText('src/a.js:3')).toBeInTheDocument();
    expect(within(annotations).getByText(/no-undef: 'x' is not defined/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Re-run failed' }));
    expect(await screen.findByText('Re-running the failed jobs.')).toBeInTheDocument();
    expect(rerunFailed).toHaveBeenCalledWith('G1', 1);
  });

  test('a running run can be cancelled; GitHub errors are explained', async () => {
    listRuns.mockResolvedValue({ runs: [run(2, { status: 'in_progress', conclusion: null })], totalCount: 1, page: 1 });
    getRun.mockResolvedValue({ run: run(2, { status: 'in_progress', conclusion: null }), jobs: [] });
    cancelRun.mockRejectedValue(Object.assign(new Error('x'), { code: 'RUN_NOT_CANCELLABLE' }));
    renderList();
    fireEvent.click(await screen.findByRole('button', { name: /Commit 2/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(await screen.findByText('The run has already finished.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Re-run failed' })).not.toBeInTheDocument();
  });

  test('a run that finished before the click: the list and its jobs reload with the real state', async () => {
    const running = run(4, { status: 'in_progress', conclusion: null });
    const finished = run(4, { status: 'completed', conclusion: 'failure', updatedAt: '2026-10-09T10:01:00Z' });
    listRuns.mockResolvedValueOnce({ runs: [running], totalCount: 1, page: 1 }).mockResolvedValue({ runs: [finished], totalCount: 1, page: 1 });
    getRun.mockResolvedValueOnce({ run: running, jobs: [{ ...failedJob, status: 'in_progress', conclusion: null }] })
      .mockResolvedValue({ run: finished, jobs: [failedJob] });
    cancelRun.mockRejectedValue(Object.assign(new Error('x'), { code: 'RUN_NOT_CANCELLABLE' }));
    renderList();
    fireEvent.click(await screen.findByRole('button', { name: /Commit 4/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));

    expect(await screen.findByText('The run has already finished.')).toBeInTheDocument();
    // The list reloads 2 s after any action, as after a successful one (GitHub needs a moment).
    expect(await screen.findByRole('button', { name: 'Re-run failed' }, { timeout: 3500 })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument();
    expect(listRuns).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(getRun).toHaveBeenCalledTimes(2));
  });

  test('deploy runs: members see why they cannot act, admins get the buttons', async () => {
    const deploy = run(3, { event: 'workflow_dispatch', title: 'Deploy a producción desde TaskMate', conclusion: 'failure' });
    listRuns.mockResolvedValue({ runs: [deploy], totalCount: 1, page: 1 });
    getRun.mockResolvedValue({ run: deploy, jobs: [] });
    const { unmount } = renderList({ isAdmin: false });
    fireEvent.click(await screen.findByRole('button', { name: /Deploy a producción/ }));
    expect(await screen.findByText(/Only the group admin can re-run or cancel a deploy/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Re-run failed' })).not.toBeInTheDocument();
    unmount();

    renderList({ isAdmin: true });
    fireEvent.click(await screen.findByRole('button', { name: /Deploy a producción/ }));
    expect(await screen.findByRole('button', { name: 'Re-run failed' })).toBeInTheDocument();
  });

  test('the log of a finished job: groups, errors and the "only errors" filter', async () => {
    renderList();
    fireEvent.click(await screen.findByRole('button', { name: /Commit 1/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'View log' }));
    const log = await screen.findByLabelText('Log of job 11');
    expect(getJobLog).toHaveBeenCalledWith('G1', 11, expect.anything());
    expect(within(log).getByText('▸ Run npm run lint')).toBeInTheDocument();
    expect(within(log).getByText('✖ Process completed with exit code 1.')).toBeInTheDocument();
    expect(within(log).getByText('otra línea')).toBeInTheDocument();
    expect(screen.getByText('Showing the end of the log.')).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('Errors only'));
    expect(within(log).queryByText('otra línea')).not.toBeInTheDocument();
    expect(within(log).getByText('3:7 error x is not defined', { normalizer: (t) => t.replace(/\s+/g, ' ').trim() })).toBeInTheDocument();
  });

  test('annotations that cannot be loaded say why instead of disappearing', async () => {
    getJobAnnotations.mockRejectedValue(Object.assign(new Error('x'), { code: 'APP_PERMISSIONS_MISSING' }));
    renderList();
    fireEvent.click(await screen.findByRole('button', { name: /Commit 1/ }));
    expect(
      await screen.findByText(/Could not load the errors and warnings: The GitHub App does not have the CI\/CD permissions/)
    ).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Errors and warnings' })).not.toBeInTheDocument();
  });

  test('annotations failing with an unknown error get a generic note', async () => {
    getJobAnnotations.mockRejectedValue(new Error('boom'));
    renderList();
    fireEvent.click(await screen.findByRole('button', { name: /Commit 1/ }));
    expect(await screen.findByText('Could not load the errors and warnings of this job.')).toBeInTheDocument();
  });

  test('a log that is not available yet', async () => {
    getJobLog.mockRejectedValue(Object.assign(new Error('x'), { code: 'LOG_NOT_AVAILABLE' }));
    renderList();
    fireEvent.click(await screen.findByRole('button', { name: /Commit 1/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'View log' }));
    expect(await screen.findByText(/The log is not available yet/)).toBeInTheDocument();
  });
});

describe('run the pipeline', () => {
  test('runs the CI on the chosen branch', async () => {
    renderList();
    fireEvent.click(await screen.findByRole('button', { name: 'Run pipeline' }));
    const dialog = screen.getByRole('dialog', { name: 'Run pipeline' });
    const branch = within(dialog).getByLabelText('Branch');
    expect(branch).toHaveValue('main');
    fireEvent.change(branch, { target: { value: 'feature/login' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Run' }));
    expect(await screen.findByText(/will run on “feature\/login”/)).toBeInTheDocument();
    expect(dispatchPipeline).toHaveBeenCalledWith('G1', 'feature/login');
  });

  test('errors stay in the dialog; without a TaskMate pipeline there is no button', async () => {
    dispatchPipeline.mockRejectedValue(Object.assign(new Error('x'), { code: 'BRANCH_NOT_FOUND' }));
    const { unmount } = renderList();
    fireEvent.click(await screen.findByRole('button', { name: 'Run pipeline' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Run' }));
    expect(await screen.findByText('That branch does not exist in the repository.')).toBeInTheDocument();
    unmount();
    renderList({ canRun: false });
    await screen.findByText('Commit 1');
    expect(screen.queryByRole('button', { name: 'Run pipeline' })).not.toBeInTheDocument();
  });
});

describe('live updates', () => {
  test('a ci_run event of the group reloads the list (debounced); other groups are ignored', async () => {
    jest.useFakeTimers();
    renderList({ connected: true });
    await screen.findByText('Commit 1');
    expect(listRuns).toHaveBeenCalledTimes(1);
    emit({ type: 'event', event: 'ci_run', gid: 'g2', data: { runId: 5 } });
    emit({ type: 'event', event: 'ci_run', gid: 'g1', data: { runId: 5 } });
    emit({ type: 'event', event: 'ci_run', gid: 'G1', data: { runId: 6 } });
    await act(async () => {
      jest.advanceTimersByTime(1100);
    });
    await waitFor(() => expect(listRuns).toHaveBeenCalledTimes(2));
  });

  test('with the live connection an active run is only checked every minute (a lost event cannot freeze it)', async () => {
    jest.useFakeTimers();
    listRuns.mockResolvedValue({ runs: [run(1, { status: 'in_progress', conclusion: null })], totalCount: 1, page: 1 });
    renderList({ connected: true });
    await screen.findByText('Commit 1');
    await act(async () => {
      jest.advanceTimersByTime(59000);
    });
    expect(listRuns).toHaveBeenCalledTimes(1);
    await act(async () => {
      jest.advanceTimersByTime(1000);
    });
    await waitFor(() => expect(listRuns).toHaveBeenCalledTimes(2));
  });

  test('the open run in progress is checked every 10 s without the live connection and every minute with it', async () => {
    jest.useFakeTimers();
    listRuns.mockResolvedValue({ runs: [run(1, { status: 'in_progress', conclusion: null })], totalCount: 1, page: 1 });
    getRun.mockResolvedValue({ run: run(1, { status: 'in_progress', conclusion: null }), jobs: [] });
    const { unmount } = renderList({ connected: false });
    fireEvent.click(await screen.findByRole('button', { name: /Commit 1/ }));
    await screen.findByText('This run has no jobs yet.');
    expect(getRun).toHaveBeenCalledTimes(1);
    await act(async () => {
      jest.advanceTimersByTime(10000);
    });
    await waitFor(() => expect(getRun).toHaveBeenCalledTimes(2));
    unmount();

    getRun.mockClear();
    renderList({ connected: true });
    fireEvent.click(await screen.findByRole('button', { name: /Commit 1/ }));
    await screen.findByText('This run has no jobs yet.');
    expect(getRun).toHaveBeenCalledTimes(1);
    await act(async () => {
      jest.advanceTimersByTime(59000);
    });
    expect(getRun).toHaveBeenCalledTimes(1);
    await act(async () => {
      jest.advanceTimersByTime(1000);
    });
    await waitFor(() => expect(getRun).toHaveBeenCalledTimes(2));
  });

  test('nothing active: no safety poll either', async () => {
    jest.useFakeTimers();
    listRuns.mockResolvedValue({ runs: [run(1)], totalCount: 1, page: 1 });
    renderList({ connected: true });
    await screen.findByText('Commit 1');
    await act(async () => {
      jest.advanceTimersByTime(180000);
    });
    expect(listRuns).toHaveBeenCalledTimes(1);
  });

  test('after a reconnection the list and the open run reload once to catch up', async () => {
    listRuns.mockResolvedValue({ runs: [run(1, { status: 'completed', conclusion: 'success' })], totalCount: 1, page: 1 });
    getRun.mockResolvedValue({ run: run(1), jobs: [] });
    const { rerender } = render(listTree({ epoch: 1 }));
    fireEvent.click(await screen.findByRole('button', { name: /Commit 1/ }));
    await screen.findByText('This run has no jobs yet.');
    expect(listRuns).toHaveBeenCalledTimes(1);
    expect(getRun).toHaveBeenCalledTimes(1);
    rerender(listTree({ epoch: 2 }));
    await waitFor(() => expect(listRuns).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(getRun).toHaveBeenCalledTimes(2));
  });

  test("the open run reloads on its own events even when another run's event follows within the debounce", async () => {
    jest.useFakeTimers();
    listRuns.mockResolvedValue({ runs: [run(1, { status: 'in_progress', conclusion: null })], totalCount: 1, page: 1 });
    getRun.mockResolvedValue({ run: run(1, { status: 'in_progress', conclusion: null }), jobs: [] });
    renderList({ connected: true });
    fireEvent.click(await screen.findByRole('button', { name: /Commit 1/ }));
    await screen.findByText('This run has no jobs yet.');
    expect(getRun).toHaveBeenCalledTimes(1);
    emit({ type: 'event', event: 'ci_job', gid: 'G1', data: { runId: 1, jobId: 11, status: 'completed' } });
    emit({ type: 'event', event: 'ci_job', gid: 'G1', data: { runId: 2, jobId: 21, status: 'in_progress' } });
    await act(async () => {
      jest.advanceTimersByTime(900);
    });
    await waitFor(() => expect(getRun).toHaveBeenCalledTimes(2));

    // Only another run's events: no reload.
    emit({ type: 'event', event: 'ci_job', gid: 'G1', data: { runId: 2, jobId: 21, status: 'completed' } });
    await act(async () => {
      jest.advanceTimersByTime(900);
    });
    expect(getRun).toHaveBeenCalledTimes(2);
  });
});
