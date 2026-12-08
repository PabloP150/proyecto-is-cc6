import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { api } from '../../api/client';
import { GroupContext } from '../GroupContext';
import GroupRolesPanel from '../GroupRolesPanel';
import GroupsView from '../GroupsView';

jest.mock('../../api/client', () => ({
  api: { get: jest.fn(), post: jest.fn(), put: jest.fn(), del: jest.fn() },
  errorMessage: (err, fallback) => err?.message || fallback,
}));

const GROUP = { gid: 'G-1', name: 'Equipo Web', adminId: 'USER-1' };
const ANA = { uid: 'USER-1', username: 'ana' };
const BETO = { uid: 'USER-2', username: 'beto' };
const UIDS = { ana: 'USER-1', beto: 'USER-2', caro: 'USER-3' };

let members;
const mountGroups = async (group = GROUP) => {
  localStorage.setItem('selectedGroupId', group.gid);
  localStorage.setItem('showGroupDetails', '1');
  render(
    <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <GroupContext.Provider value={{
        selectedGroupId: group.gid,
        setSelectedGroupId: jest.fn(),
        setSelectedGroupName: jest.fn(),
        groups: [group],
        setGroups: jest.fn(),
        refreshGroups: jest.fn().mockResolvedValue([group]),
      }}>
        <GroupsView />
      </GroupContext.Provider>
    </MemoryRouter>
  );
  // Members, then each member's roles, load right after mounting: let them land inside act.
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
};

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('userId', 'user-1');
  members = [ANA, BETO];
  api.get.mockReset();
  api.post.mockReset();
  api.del.mockReset();
  api.get.mockImplementation((path) => {
    if (path.endsWith('/members')) return Promise.resolve({ members });
    const lookup = /getuid\?username=(.*)$/.exec(path);
    if (lookup) {
      const uid = UIDS[decodeURIComponent(lookup[1]).toLowerCase()];
      return uid ? Promise.resolve({ uid }) : Promise.reject(new Error('User not found'));
    }
    return Promise.resolve({ roles: [], data: [] });
  });
});

// Each member's roles load in the background; let those requests settle inside act.
afterEach(async () => {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
});

const openAddUser = async () => {
  fireEvent.click(await screen.findByRole('button', { name: 'Add User' }));
  return screen.getByLabelText('Username');
};

describe('Add User', () => {
  it('someone who is already a member is not added again', async () => {
    await mountGroups();
    expect(await screen.findByText('beto')).toBeInTheDocument();
    fireEvent.change(await openAddUser(), { target: { value: 'BETO' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));

    expect(await screen.findByText('beto is already a member of this group')).toBeInTheDocument();
    expect(api.post).not.toHaveBeenCalled();
    expect(screen.getAllByText('beto')).toHaveLength(1);
  });

  it('a new member is listed as the server has them, and Enter submits', async () => {
    await mountGroups();
    await screen.findByText('beto');
    api.post.mockImplementation(() => {
      members = [ANA, BETO, { uid: 'USER-3', username: 'caro' }];
      return Promise.resolve({});
    });
    const field = await openAddUser();
    fireEvent.change(field, { target: { value: 'CARO' } });
    fireEvent.keyDown(field, { key: 'Enter' });

    expect(await screen.findByText('User added to the group')).toBeInTheDocument();
    expect(api.post).toHaveBeenCalledWith('/api/groups/join', { uid: 'USER-3', gid: 'G-1' });
    expect(await screen.findByText('caro')).toBeInTheDocument();
    expect(screen.queryByText('CARO')).not.toBeInTheDocument();
  });
});

describe('leaving or deleting a group asks first', () => {
  it('Leave Group: Cancel keeps everything; confirming says who is the new admin', async () => {
    await mountGroups();
    fireEvent.click(await screen.findByRole('button', { name: 'Leave Group' }));
    const dialog = screen.getByRole('dialog', { name: 'Leave “Equipo Web”?' });
    expect(dialog).toHaveTextContent('the admin role passes to the member who joined the group earliest');

    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(api.del).not.toHaveBeenCalled();

    api.del.mockResolvedValue({ result: 'transferred', newAdminId: 'USER-2' });
    fireEvent.click(screen.getByRole('button', { name: 'Leave Group' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Leave Group' }));

    expect(await screen.findByText('You left “Equipo Web”. beto is now the admin')).toBeInTheDocument();
    expect(api.del).toHaveBeenCalledWith('/api/groups/leave', { body: { uid: 'user-1', gid: 'G-1' } });
  });

  it('the only member deleting the group is warned that it cannot be undone', async () => {
    members = [ANA];
    await mountGroups();
    fireEvent.click(await screen.findByRole('button', { name: 'Delete Group' }));
    const dialog = screen.getByRole('dialog', { name: 'Delete “Equipo Web”?' });
    expect(dialog).toHaveTextContent('deleted with all its tasks, milestones and roles. This cannot be undone.');

    api.del.mockResolvedValue({ result: 'deleted', newAdminId: null });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete Group' }));
    expect(await screen.findByText('Group “Equipo Web” deleted')).toBeInTheDocument();
  });

  it('a member abandoning the group confirms and is told so', async () => {
    await mountGroups({ ...GROUP, adminId: 'USER-2' });
    fireEvent.click(await screen.findByRole('button', { name: 'Abandon Group' }));
    const dialog = screen.getByRole('dialog', { name: 'Leave “Equipo Web”?' });
    expect(dialog).toHaveTextContent('An admin can add you again.');

    api.del.mockResolvedValue({ result: 'left', newAdminId: null });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Abandon Group' }));
    expect(await screen.findByText('You left “Equipo Web”')).toBeInTheDocument();
  });
});

describe('Group Roles panel', () => {
  const ROLE = { gr_id: 'R-1', gr_name: 'QA', gr_color: '#336699', gr_icon: 'star' };
  const panel = (props) => render(<GroupRolesPanel groupId="G-1" isLeader roles={[ROLE]} loading={false} error={null}
    createRole={jest.fn()} updateRole={jest.fn()} deleteRole={jest.fn()} {...props} />);

  it('a failed save keeps the editor on the same role', async () => {
    const updateRole = jest.fn().mockRejectedValue(new Error('A role with that name already exists in this group'));
    const createRole = jest.fn();
    panel({ updateRole, createRole });

    fireEvent.click(screen.getByRole('button', { name: 'Edit role QA' }));
    fireEvent.change(screen.getByRole('textbox', { name: /^Name/ }), { target: { value: 'Dev' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByText('A role with that name already exists in this group')).toBeInTheDocument();
    expect(screen.getByText('Edit Role')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(updateRole).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled());
    expect(updateRole).toHaveBeenLastCalledWith('R-1', expect.objectContaining({ gr_name: 'Dev' }));
    expect(createRole).not.toHaveBeenCalled();
  });

  it('deleting a role asks first and says it is removed from its members', async () => {
    const deleteRole = jest.fn().mockResolvedValue();
    panel({ deleteRole });

    fireEvent.click(screen.getByRole('button', { name: 'Delete role QA' }));
    const dialog = screen.getByRole('dialog', { name: 'Delete the role “QA”?' });
    expect(dialog).toHaveTextContent('removed from every member who has it');
    expect(deleteRole).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete Role' }));
    expect(await screen.findByText('Role deleted')).toBeInTheDocument();
    expect(deleteRole).toHaveBeenCalledWith('R-1');
  });
});
