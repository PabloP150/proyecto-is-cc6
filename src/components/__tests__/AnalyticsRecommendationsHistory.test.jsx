import { act, fireEvent, render, screen } from '@testing-library/react';
import { api } from '../../api/client';
import AnalyticsDashboard from '../AnalyticsDashboard';
import { GroupContext } from '../GroupContext';

jest.mock('../../api/client', () => ({
  api: { get: jest.fn(), post: jest.fn(), put: jest.fn(), del: jest.fn() },
  errorMessage: (err, fallback) => err?.message || fallback,
  getAuthToken: () => 'jwt',
}));

// A controllable /insights socket: what the page sends, and a way to deliver server messages.
const mockSocket = {
  connected: true,
  sent: [],
  onMessage: null,
  // Stable like the real hook's sendMessage (the page re-asks for the history when it changes).
  send(message) {
    mockSocket.sent.push(message);
    return mockSocket.connected;
  },
};
jest.mock('../../hooks/useWebSocket', () => ({
  __esModule: true,
  default: (_url, _token, options) => {
    mockSocket.onMessage = options.onMessage;
    return { sendMessage: mockSocket.send, isConnected: mockSocket.connected, error: null, connect: () => {} };
  },
}));

const member = (username, roles, utilization = 33) => ({
  username, roles, current_workload: 1, capacity: 3, utilization, status: 'light',
});
const dashboard = (members = [member('ana', ['QA']), member('beto', ['Frontend'], 10)]) => ({
  success: true,
  data: {
    team_analytics: { team_members: [] },
    workload_distribution: { workload_distribution: members },
    expertise_rankings: { expertise_rankings: {} },
  },
});

const ui = (groupId) => (
  <GroupContext.Provider value={{ selectedGroupId: groupId, selectedGroupName: 'Group' }}>
    <AnalyticsDashboard />
  </GroupContext.Provider>
);

const entry = (overrides) => ({
  requestId: 'r1',
  taskDescription: 'Build the login page',
  taskCategory: 'frontend',
  status: 'done',
  recommendations: [{ username: 'CANDIDATE', score: 90, reasoning: 'Free this week' }],
  suggestedPlan: null,
  error: null,
  createdAt: '2026-12-07T18:00:00.000Z',
  ...overrides,
});

const serverSends = (message) => act(() => mockSocket.onMessage(message));
const history = (groupId, entries) => serverSends({ event: 'analytics_history', groupId, entries });
const historyRequests = () => mockSocket.sent.filter((message) => message.type === 'analytics_history');
const analyticsRequests = () => mockSocket.sent.filter((message) => message.type === 'analytics');
const description = () => screen.getByPlaceholderText('Describe the task you need to assign...');
const askButton = () => screen.getByRole('button', { name: /Get Recommendations|Analyzing/ });
// Each saved request is a <details> (role group); only the newest starts open.
const savedRequests = () => screen.queryAllByRole('group');

beforeEach(() => {
  mockSocket.connected = true;
  mockSocket.sent = [];
  api.get.mockResolvedValue(dashboard());
});

describe('AI recommendations survive leaving the page (kept by the server, like the AI Bot chat)', () => {
  it('asks for the group\'s saved requests on open and shows them, the newest one open', async () => {
    render(ui('G1'));
    await screen.findByText('ana');
    expect(historyRequests()).toEqual([{ type: 'analytics_history', groupId: 'G1' }]);

    history('g1', [
      entry({ requestId: 'r2', taskDescription: 'Newest task' }),
      entry({ requestId: 'r1', taskDescription: 'Older task', recommendations: [{ username: 'OLDER', score: 50 }] }),
    ]);

    const items = savedRequests();
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveAttribute('open');
    expect(items[1]).not.toHaveAttribute('open');
    expect(items[0]).toHaveTextContent('Newest task');
    expect(items[0]).toHaveTextContent('CANDIDATE');
    expect(items[1]).toHaveTextContent('OLDER');
  });

  it('leaving the tab and coming back shows the answers again', async () => {
    const view = render(ui('g1'));
    await screen.findByText('ana');
    history('g1', [entry()]);
    expect(screen.getByText('CANDIDATE')).toBeInTheDocument();
    view.unmount();

    mockSocket.sent = [];
    render(ui('g1'));
    await screen.findByText('ana');
    expect(screen.queryByText('CANDIDATE')).not.toBeInTheDocument(); // until the server answers
    expect(historyRequests()).toHaveLength(1);
    history('g1', [entry()]);
    expect(screen.getByText('CANDIDATE')).toBeInTheDocument();
  });

  it('a request goes out with the group; once the server keeps it the box clears and the answer fills in', async () => {
    render(ui('g1'));
    await screen.findByText('ana');
    fireEvent.change(description(), { target: { value: '  Build the login page  ' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Category:' }), { target: { value: 'backend' } });
    fireEvent.click(askButton());

    expect(analyticsRequests()).toEqual([expect.objectContaining({
      action: 'get_task_assignment_recommendations',
      data: expect.objectContaining({ task_description: 'Build the login page', task_category: 'backend', group_id: 'g1' }),
    })]);
    expect(askButton()).toHaveTextContent('Analyzing...');
    expect(askButton()).toBeDisabled();

    history('g1', [entry({ status: 'pending', recommendations: [], taskCategory: 'backend' })]);
    expect(description()).toHaveValue('');
    expect(screen.getByText(/You can leave this page/)).toBeInTheDocument();
    expect(askButton()).toBeDisabled(); // still analyzing

    history('g1', [entry({ taskCategory: 'backend' })]);
    expect(screen.getByText('CANDIDATE')).toBeInTheDocument();
    expect(askButton()).toHaveTextContent('Get Recommendations');
  });

  it('switching group drops the other group\'s answers and ignores the late ones', async () => {
    const view = render(ui('g1'));
    await screen.findByText('ana');
    history('g1', [entry()]);
    fireEvent.change(description(), { target: { value: 'draft for g1' } });

    view.rerender(ui('g2'));
    await screen.findByText('ana');
    expect(screen.queryByText('CANDIDATE')).not.toBeInTheDocument();
    expect(description()).toHaveValue('');
    expect(historyRequests().at(-1)).toEqual({ type: 'analytics_history', groupId: 'g2' });

    history('g1', [entry({ requestId: 'late' })]); // an answer for g1 arriving now
    expect(screen.queryByText('CANDIDATE')).not.toBeInTheDocument();
    history('g2', []);
    expect(savedRequests()).toHaveLength(0);
  });

  it('Refresh keeps what is typed and the answers on screen', async () => {
    render(ui('g1'));
    await screen.findByText('ana');
    history('g1', [entry()]);
    fireEvent.change(description(), { target: { value: 'half-written task' } });

    let finish;
    api.get.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(screen.getByRole('button', { name: 'Refreshing...' })).toBeDisabled();
    expect(screen.queryByText('Loading analytics data...')).not.toBeInTheDocument();

    await act(async () => finish(dashboard([member('ana', ['QA']), member('caro', [], 0)])));
    await screen.findByText('caro');
    expect(description()).toHaveValue('half-written task');
    expect(screen.getByText('CANDIDATE')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Refresh' })).toBeEnabled();
  });

  it('a refused request keeps the text and shows why, with the workload suggestion (not saved)', async () => {
    render(ui('g1'));
    await screen.findByText('ana');
    fireEvent.change(description(), { target: { value: 'Too many' } });
    fireEvent.click(askButton());
    const { requestId } = analyticsRequests()[0];

    serverSends({ event: 'analytics_error', requestId: 'someone-else', code: 'LLM_ERROR' });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    serverSends({ event: 'analytics_error', requestId, code: 'RATE_LIMITED' });

    expect(screen.getByRole('alert')).toHaveTextContent(
      'Too many requests: wait a minute and try again. Suggestion based on the current workload (not saved):');
    expect(screen.getByText(/beto is currently at 10%/)).toBeInTheDocument();
    expect(description()).toHaveValue('Too many');
    expect(askButton()).toBeEnabled();
  });

  it('a saved request the AI did not answer explains why and shows the workload suggestion', async () => {
    render(ui('g1'));
    await screen.findByText('ana');
    history('g1', [entry({ status: 'failed', recommendations: [], error: { code: 'LLM_TIMEOUT' } })]);

    const [item] = savedRequests();
    expect(item).toHaveTextContent('No AI answer');
    expect(item).toHaveTextContent('The AI took too long to answer. Suggestion based on the current workload:');
    expect(item).toHaveTextContent('beto is currently at 10%');
  });

  it('an answer with nobody to recommend says so', async () => {
    render(ui('g1'));
    await screen.findByText('ana');
    history('g1', [entry({ recommendations: [] })]);
    expect(screen.getByText('The AI found no one to recommend for this task.')).toBeInTheDocument();
  });

  it('without a connection nothing is sent: the reason and the workload suggestion are shown', async () => {
    mockSocket.connected = false;
    render(ui('g1'));
    await screen.findByText('ana');
    expect(historyRequests()).toEqual([]);

    fireEvent.change(description(), { target: { value: 'Offline task' } });
    fireEvent.click(askButton());
    expect(analyticsRequests()).toEqual([]);
    expect(screen.getByRole('alert')).toHaveTextContent('Not connected to the server.');
    expect(await screen.findByText(/beto is currently at 10%/)).toBeInTheDocument();
  });
});
