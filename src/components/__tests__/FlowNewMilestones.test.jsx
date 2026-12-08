import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { api } from '../../api/client';
import Flow from '../flow/Flow';
import { GroupContext } from '../GroupContext';

jest.mock('../../api/client', () => ({
  api: { get: jest.fn(), post: jest.fn(), put: jest.fn(), del: jest.fn() },
  errorMessage: (err, fallback) => err?.message || fallback,
}));

// React Flow needs layout APIs jsdom lacks: the canvas only records the nodes it is given.
const mockCanvas = { props: null };
jest.mock('@xyflow/react', () => {
  const React = require('react');
  const ReactFlow = (props) => {
    mockCanvas.props = props;
    return React.createElement('div', { 'data-testid': 'canvas' }, props.children);
  };
  return {
    __esModule: true,
    ReactFlow,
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

const EXISTING = { nid: 'n1', gid: 'g1', name: 'Kickoff', description: '', date: '2026-12-01', completed: false, percentage: 0, x_pos: 10, y_pos: 10 };
const TASK = { tid: 't1', gid: 'g1', name: 'Login page', description: '', datetime: '2026-12-08 10:30', percentage: 40 };

const CARD = 180;
const overlaps = (a, b) => a.x < b.x + CARD && a.x + CARD > b.x && a.y < b.y + CARD && a.y + CARD > b.y;

// The server echoes what was posted.
const echoNode = (url, body) => Promise.resolve({ data: { nid: body.nid || 'new-1', ...body } });

const showFlow = async () => {
  render(
    <GroupContext.Provider value={{ selectedGroupId: 'g1', selectedGroupName: 'g1' }}>
      <Flow handleNodeEdit={jest.fn()} setSelectedNode={jest.fn()} />
    </GroupContext.Provider>
  );
  await waitFor(() => expect(mockCanvas.props.nodes).toHaveLength(1));
};

const lastPosted = () => api.post.mock.calls[api.post.mock.calls.length - 1][1];

describe('Milestone Planner — new milestones', () => {
  beforeEach(() => {
    mockCanvas.props = null;
    api.post.mockReset();
    api.post.mockImplementation(echoNode);
    api.get.mockImplementation((url) => {
      if (url.startsWith('/api/nodes/group/')) return Promise.resolve({ data: [EXISTING] });
      if (url.startsWith('/api/tasks?gid=')) return Promise.resolve({ data: [TASK] });
      return Promise.resolve({ data: [] });
    });
  });

  it('a new milestone takes a free spot instead of landing on the one at (10, 10)', async () => {
    await showFlow();

    fireEvent.change(screen.getByLabelText('Milestone name'), { target: { value: 'Beta', name: 'name' } });
    fireEvent.change(screen.getByLabelText('Milestone date'), { target: { value: '2026-12-20', name: 'date' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add Milestone' }));

    await waitFor(() => expect(mockCanvas.props.nodes).toHaveLength(2));
    const spot = { x: lastPosted().x_pos, y: lastPosted().y_pos };
    expect(overlaps(spot, { x: 10, y: 10 })).toBe(false);
  });

  it('an imported task gets a free spot and a card that can save its progress', async () => {
    await showFlow();

    fireEvent.click(screen.getByRole('button', { name: 'Import Task' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Login page' }));

    await waitFor(() => expect(mockCanvas.props.nodes).toHaveLength(2));
    const posted = lastPosted();
    expect(posted).toEqual(expect.objectContaining({ nid: 't1', percentage: 40 }));
    expect(overlaps({ x: posted.x_pos, y: posted.y_pos }, { x: 10, y: 10 })).toBe(false);

    // The card used to come without setRefresh, so saving its % reported an error after saving it.
    const imported = mockCanvas.props.nodes[1];
    expect(imported.data.percentage).toBe(40);
    expect(typeof imported.data.setRefresh).toBe('function');
    expect(typeof imported.data.toggleCompletion).toBe('function');
  });
});
