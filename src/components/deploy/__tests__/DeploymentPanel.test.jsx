import { ThemeProvider } from '@mui/material/styles';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { getDeployTarget, getDeployments, linkDeployTarget, unlinkDeployTarget } from '../../../api/deploy';
import theme from '../../../theme/theme';
import { RealtimeContext } from '../../realtime/RealtimeContext';
import DeploymentPanel from '../DeploymentPanel';

jest.mock('../../../api/deploy', () => ({
  getDeployTarget: jest.fn(),
  getDeployments: jest.fn(),
  linkDeployTarget: jest.fn(),
  unlinkDeployTarget: jest.fn(),
}));

const GID = 'G1';
const TARGET = { provider: 'vercel', projectRef: 'prj_abc123' };
const row = (id, state, extra = {}) => ({
  provider: 'vercel',
  deploymentId: id,
  state,
  environment: 'preview',
  branch: 'feature/login',
  commitSha: 'a'.repeat(40),
  url: `https://${id}.vercel.app`,
  createdAt: '2026-12-07T10:00:00Z',
  updatedAt: '2026-12-07T10:01:00Z',
  ...extra,
});

const listeners = new Set();
const subscribe = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
const emit = (message) => act(() => listeners.forEach((fn) => fn(message)));

const renderPanel = ({ isAdmin = true, epoch = 0 } = {}) => {
  const ui = (e) => (
    <ThemeProvider theme={theme}>
      <RealtimeContext.Provider value={{ connected: true, epoch: e, subscribe }}>
        <DeploymentPanel gid={GID} isAdmin={isAdmin} />
      </RealtimeContext.Provider>
    </ThemeProvider>
  );
  const view = render(ui(epoch));
  return { ...view, setEpoch: (e) => view.rerender(ui(e)) };
};

beforeEach(() => {
  listeners.clear();
  getDeployTarget.mockReset().mockResolvedValue(TARGET);
  getDeployments.mockReset().mockResolvedValue([]);
  linkDeployTarget.mockReset().mockResolvedValue(TARGET);
  unlinkDeployTarget.mockReset().mockResolvedValue(null);
});

test('an admin links the Vercel project and sees the empty list', async () => {
  getDeployTarget.mockResolvedValueOnce(null);
  renderPanel();
  fireEvent.change(await screen.findByRole('textbox', { name: 'Vercel Project ID' }), { target: { value: ' prj_abc123 ' } });
  fireEvent.click(screen.getByRole('button', { name: 'Link' }));
  expect(await screen.findByText(/No deployments received yet/)).toBeInTheDocument();
  expect(linkDeployTarget).toHaveBeenCalledWith(GID, { provider: 'vercel', projectRef: 'prj_abc123' });
  expect(screen.getByText('prj_abc123')).toBeInTheDocument();
});

test('a member without a linked project is told an admin links it', async () => {
  getDeployTarget.mockResolvedValue(null);
  renderPanel({ isAdmin: false });
  expect(await screen.findByText(/A group admin\s+can link it/)).toBeInTheDocument();
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
});

test('lists deployments with their state, and a failure shows its reason', async () => {
  getDeployments.mockResolvedValue([
    row('dpl_ok', 'ready', { environment: 'production', branch: 'main' }),
    row('dpl_bad', 'error', { errorMessage: 'Build failed: exit 1' }),
  ]);
  renderPanel();
  expect(await screen.findByText('Deployed')).toBeInTheDocument();
  expect(screen.getByText('Failed')).toBeInTheDocument();
  expect(screen.getByText('production')).toBeInTheDocument();
  expect(screen.getByText('Build failed: exit 1')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'https://dpl_ok.vercel.app' })).toHaveAttribute('target', '_blank');
});

test('a deployment event of the group reloads the list by itself, without the full-panel spinner', async () => {
  renderPanel();
  expect(await screen.findByText(/No deployments received yet/)).toBeInTheDocument();
  getDeployments.mockResolvedValue([row('dpl_new', 'building')]);
  emit({ type: 'event', event: 'vercel_deployment', gid: 'other-group', data: { state: 'building' } });
  emit({ type: 'event', event: 'vercel_deployment', gid: GID, data: { deploymentId: 'dpl_new', state: 'building' } });
  // The list stays on screen while it reloads.
  expect(screen.getByText(/No deployments received yet/)).toBeInTheDocument();
  expect(await screen.findByText('Building', {}, { timeout: 3000 })).toBeInTheDocument();
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
  expect(getDeployments).toHaveBeenCalledTimes(2);
});

test('after a reconnection the list reloads to catch up', async () => {
  const view = renderPanel({ epoch: 1 });
  expect(await screen.findByText(/No deployments received yet/)).toBeInTheDocument();
  getDeployments.mockResolvedValue([row('dpl_missed', 'ready')]);
  view.setEpoch(2);
  expect(await screen.findByText('Deployed')).toBeInTheDocument();
});

test('an admin unlinks the project', async () => {
  renderPanel();
  fireEvent.click(await screen.findByRole('button', { name: 'Unlink' }));
  getDeployTarget.mockResolvedValue(null);
  await waitFor(() => expect(unlinkDeployTarget).toHaveBeenCalledWith(GID, { provider: 'vercel' }));
  expect(await screen.findByRole('textbox', { name: 'Vercel Project ID' })).toBeInTheDocument();
});
