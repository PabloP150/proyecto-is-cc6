import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { api } from '../../api/client';
import BlockDiagram from '../BlockDiagram';
import CustomNode from '../flow/CustomNode';

jest.mock('../../api/client', () => ({
  api: { get: jest.fn(), post: jest.fn(), put: jest.fn(), del: jest.fn() },
  errorMessage: (err, fallback) => err?.message || fallback,
}));

jest.mock('@xyflow/react', () => ({
  __esModule: true,
  Handle: () => null,
  Position: { Left: 'left', Right: 'right', Top: 'top', Bottom: 'bottom' },
}));

// The canvas is replaced by one "Edit" button for a milestone as the API returns it: its DATE
// column comes back as local midnight in ISO form (06:00 UTC in America/Guatemala).
const MILESTONE = { nid: 'n1', name: 'Login page', description: 'Form', date: '2026-12-07T06:00:00.000Z' };
jest.mock('../flow/Flow', () => ({
  __esModule: true,
  default: ({ handleNodeEdit }) => <button type="button" onClick={() => handleNodeEdit(MILESTONE)}>Edit Login page</button>,
}));

const ORIGINAL_TZ = process.env.TZ;
beforeAll(() => { process.env.TZ = 'America/Guatemala'; });
afterAll(() => {
  if (ORIGINAL_TZ === undefined) delete process.env.TZ;
  else process.env.TZ = ORIGINAL_TZ;
});

beforeEach(() => {
  api.put.mockReset();
  api.put.mockResolvedValue({});
});

const openEditor = () => {
  render(<BlockDiagram />);
  fireEvent.click(screen.getByRole('button', { name: 'Edit Login page' }));
};
const dateInput = () => screen.queryByLabelText('Milestone Date:');
const savedBodies = () => api.put.mock.calls.map(([path, body]) => [path, body.date]);

describe('Edit Milestone keeps the day', () => {
  it('opens on the milestone day and saving without changes sends that same day', async () => {
    openEditor();
    expect(dateInput()).toHaveValue('2026-12-07');

    fireEvent.change(screen.getByLabelText('Milestone Description:'), { target: { value: 'Form v2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(dateInput()).toBeNull()); // saved and closed
    expect(savedBodies()).toEqual([
      ['/api/nodes/n1', '2026-12-07'],
      ['/api/tasks/nodes/n1', '2026-12-07'],
    ]);
  });

  it('a new day picked in the editor is sent as picked', async () => {
    openEditor();
    fireEvent.change(dateInput(), { target: { value: '2026-12-20' } });
    expect(dateInput()).toHaveValue('2026-12-20');

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(dateInput()).toBeNull());
    expect(savedBodies().map(([, date]) => date)).toEqual(['2026-12-20', '2026-12-20']);
  });

  it('the editor closes with its ✕ button', () => {
    openEditor();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(dateInput()).toBeNull();
  });
});

describe('milestone card deadline', () => {
  const card = (date) => render(<CustomNode id="n1" data={{ name: 'M', description: '', date, percentage: 0, completed: false }} />);

  it('a day typed in the creation bar shows that day', () => {
    card('2026-12-15');
    expect(screen.getByText('Deadline: 12/15/2026')).toBeInTheDocument();
  });

  it('a day loaded from the API shows that day', () => {
    card('2026-12-14T06:00:00.000Z');
    expect(screen.getByText('Deadline: 12/14/2026')).toBeInTheDocument();
  });
});
