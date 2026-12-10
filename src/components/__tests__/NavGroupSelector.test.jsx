import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { GroupContext } from '../GroupContext';
import NavGroupSelector from '../NavGroupSelector';

const GROUPS = [{ gid: 'G1', name: 'Equipo Web' }, { gid: 'G2', name: 'Equipo Móvil' }];

const renderSelector = (overrides = {}) => {
  const ctx = {
    selectedGroupId: 'G1',
    selectedGroupName: 'Equipo Web',
    groups: GROUPS,
    setSelectedGroupId: jest.fn(),
    setSelectedGroupName: jest.fn(),
    refreshGroups: jest.fn().mockResolvedValue(GROUPS),
    startNewProject: jest.fn(),
    ...overrides,
  };
  render(
    <MemoryRouter initialEntries={['/home']}>
      <GroupContext.Provider value={ctx}>
        <NavGroupSelector />
        <Routes>
          <Route path="/home" element={<p>home page</p>} />
          <Route path="/chat" element={<p>chat page</p>} />
        </Routes>
      </GroupContext.Provider>
    </MemoryRouter>
  );
  return ctx;
};

describe('NavGroupSelector', () => {
  it('shows the current group and switches to another one', () => {
    const { setSelectedGroupId, setSelectedGroupName } = renderSelector();
    const button = screen.getByRole('button', { name: /Current group: Equipo Web/ });
    fireEvent.click(button);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Equipo Móvil' }));
    expect(setSelectedGroupId).toHaveBeenCalledWith('G2');
    expect(setSelectedGroupName).toHaveBeenCalledWith('Equipo Móvil');
  });

  it('shows New project when no group is selected', () => {
    renderSelector({ selectedGroupId: null, selectedGroupName: '' });
    expect(screen.getByRole('button', { name: /Current group: New project/ })).toBeInTheDocument();
  });

  it('New project clears the group and opens the chat', () => {
    const ctx = renderSelector();
    fireEvent.click(screen.getByRole('button', { name: /Current group: Equipo Web/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'New project' }));
    expect(ctx.startNewProject).toHaveBeenCalledTimes(1);
    expect(screen.getByText('chat page')).toBeInTheDocument();
  });
});
