import { act, render, screen, waitFor } from '@testing-library/react';
import { api } from '../../api/client';
import Flow from '../flow/Flow';
import { GroupContext } from '../GroupContext';

jest.mock('../../api/client', () => ({
  api: { get: jest.fn(), post: jest.fn(), put: jest.fn(), del: jest.fn() },
  errorMessage: (err, fallback) => err?.message || fallback,
}));

// Records the canvas props: React Flow calls onNodesDelete / onEdgesDelete with everything the
// user had selected when pressing Backspace.
const mockCanvas = { props: null };
jest.mock('@xyflow/react', () => {
  const React = require('react');
  return {
    __esModule: true,
    ReactFlow: (props) => {
      mockCanvas.props = props;
      return React.createElement('div', { 'data-testid': 'canvas' });
    },
    Background: () => null,
    Controls: () => null,
    Handle: () => null,
    ConnectionMode: { Loose: 'loose' },
    MarkerType: { ArrowClosed: 'arrowclosed' },
    Position: { Left: 'left', Right: 'right', Top: 'top', Bottom: 'bottom' },
    addEdge: (edge, edges) => [...edges, edge],
    applyEdgeChanges: (changes, edges) => edges,
    applyNodeChanges: (changes, nodes) => nodes,
  };
});

const httpError = (status, message) => Object.assign(new Error(message), { status });

const renderFlow = async () => {
  render(
    <GroupContext.Provider value={{ selectedGroupId: 'g1', selectedGroupName: 'G' }}>
      <Flow handleNodeEdit={jest.fn()} setSelectedNode={jest.fn()} />
    </GroupContext.Provider>
  );
  await waitFor(() => expect(mockCanvas.props).not.toBeNull());
};

beforeEach(() => {
  mockCanvas.props = null;
  api.get.mockReset();
  api.get.mockResolvedValue({ data: [] });
  api.del.mockReset();
  api.del.mockResolvedValue({});
});

describe('deleting several milestones or connections at once', () => {
  it('deletes every selected milestone, not only the first', async () => {
    await renderFlow();
    await act(() => mockCanvas.props.onNodesDelete([{ id: 'n1' }, { id: 'n2' }, { id: 'n3' }]));
    expect(api.del.mock.calls.map(([path]) => path)).toEqual(['/api/nodes/n1', '/api/nodes/n2', '/api/nodes/n3']);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('deletes every selected connection', async () => {
    await renderFlow();
    await act(() => mockCanvas.props.onEdgesDelete([{ id: 'e1' }, { id: 'e2' }]));
    expect(api.del.mock.calls.map(([path]) => path)).toEqual(['/api/edges/e1', '/api/edges/e2']);
  });

  it('a connection already deleted with its milestone (404) is not an error', async () => {
    await renderFlow();
    api.del.mockRejectedValueOnce(httpError(404, 'Edge not found'));
    await act(() => mockCanvas.props.onEdgesDelete([{ id: 'e1' }]));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('a real failure is shown and the canvas reloads from the server', async () => {
    await renderFlow();
    const loads = api.get.mock.calls.length;
    api.del.mockResolvedValueOnce({}).mockRejectedValueOnce(httpError(500, 'Database unavailable'));
    await act(() => mockCanvas.props.onNodesDelete([{ id: 'n1' }, { id: 'n2' }]));
    expect(await screen.findByRole('alert')).toHaveTextContent('Database unavailable');
    await waitFor(() => expect(api.get.mock.calls.length).toBeGreaterThan(loads));
  });
});
