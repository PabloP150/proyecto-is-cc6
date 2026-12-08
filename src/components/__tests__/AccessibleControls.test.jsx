import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { api } from '../../api/client';
import AssignRolesDialog from '../AssignRolesDialog';
import { GroupContext } from '../GroupContext';
import Login from '../Login';
import SeleccionarPersona from '../SeleccionarPersona';

jest.mock('../../api/client', () => ({
  api: { get: jest.fn(), post: jest.fn(), put: jest.fn(), del: jest.fn() },
  errorMessage: (err, fallback) => err?.message || fallback,
}));

// Controls that screen readers announced without a name, found in the module-by-module E2E pass.
describe('controls have accessible names', () => {
  beforeEach(() => {
    api.get.mockReset();
  });

  it('Login: the eye button says what it does and shows the password', () => {
    render(
      <MemoryRouter>
        <GroupContext.Provider value={{ setSelectedGroupId: jest.fn(), setSelectedGroupName: jest.fn(), refreshGroups: jest.fn() }}>
          <Login onLogin={jest.fn()} />
        </GroupContext.Provider>
      </MemoryRouter>
    );

    const password = screen.getByLabelText(/^Password/);
    expect(password).toHaveAttribute('type', 'password');
    fireEvent.click(screen.getByRole('button', { name: 'Show password' }));
    expect(password).toHaveAttribute('type', 'text');
    expect(screen.getByRole('button', { name: 'Hide password' })).toBeInTheDocument();
  });

  it('task assignment: each member switch is named after the member', async () => {
    api.get.mockResolvedValue({ data: [{ uid: 'u2', completed: true }] });
    render(
      <GroupContext.Provider value={{ selectedGroupId: 'g1' }}>
        <SeleccionarPersona tid="t1" members={[{ uid: 'u1', username: 'ana' }, { uid: 'u2', username: 'luis' }]} />
      </GroupContext.Provider>
    );

    fireEvent.click(screen.getByRole('button', { name: 'Assign user' }));
    await waitFor(() => expect(screen.getByRole('checkbox', { name: 'luis' })).toBeChecked());
    expect(screen.getByRole('checkbox', { name: 'ana' })).not.toBeChecked();
  });

  describe('AssignRolesDialog', () => {
    const ROLES = [{ gr_id: 'r1', gr_name: 'Team Leader' }, { gr_id: 'r2', gr_name: 'Backend' }];

    // Resolves once the user's roles have loaded (Team Leader checked).
    const showDialog = async (props = {}) => {
      render(
        <AssignRolesDialog
          open
          onClose={jest.fn()}
          groupId="g1"
          roles={ROLES}
          selectedUser={{ uid: 'u1', username: 'ana' }}
          getUserRoles={jest.fn().mockResolvedValue(['r1'])}
          onAssign={jest.fn().mockResolvedValue()}
          onRemove={jest.fn().mockResolvedValue()}
          {...props}
        />
      );
      await waitFor(() => expect(screen.getByRole('checkbox', { name: 'Team Leader' })).toBeChecked());
    };

    it('names each role checkbox after the role', async () => {
      await showDialog();
      expect(screen.getByRole('checkbox', { name: 'Backend' })).not.toBeChecked();
    });

    it('a failed assignment is shown in the dialog, not in a browser alert', async () => {
      const alertSpy = jest.spyOn(window, 'alert').mockImplementation(() => {});
      const onAssign = jest.fn().mockRejectedValue(new Error('Role does not belong to this group'));
      await showDialog({ onAssign });

      const backend = screen.getByRole('checkbox', { name: 'Backend' });
      fireEvent.click(backend);

      const error = await within(screen.getByRole('dialog')).findByRole('alert');
      expect(onAssign).toHaveBeenCalledWith('u1', 'r2');
      expect(error).toHaveTextContent('Could not assign the role: Role does not belong to this group');
      expect(backend).not.toBeChecked();
      expect(alertSpy).not.toHaveBeenCalled();
      alertSpy.mockRestore();
    });
  });
});
