import { act, render, screen } from '@testing-library/react';
import { useContext } from 'react';
import { api } from '../../api/client';
import { GroupContext, GroupProvider } from '../GroupContext';

jest.mock('../../api/client', () => ({
  api: { get: jest.fn() },
}));

let ctx;
const Probe = () => {
  ctx = useContext(GroupContext);
  return <div data-testid="group">{`${ctx.selectedGroupId ?? 'none'}|${ctx.selectedGroupName}`}</div>;
};

const renderProvider = () => render(<GroupProvider><Probe /></GroupProvider>);

describe('GroupContext', () => {
  beforeEach(() => {
    localStorage.clear();
    ctx = null;
  });

  it('restores the selected group from localStorage on the first render', () => {
    localStorage.setItem('selectedGroupId', 'g-42');
    localStorage.setItem('selectedGroupName', 'Proyecto X');

    renderProvider();

    expect(screen.getByTestId('group')).toHaveTextContent('g-42|Proyecto X');
  });

  it('starts empty when nothing is stored', () => {
    renderProvider();
    expect(screen.getByTestId('group')).toHaveTextContent('none|');
  });

  it('keeps localStorage in sync with the selection and clears it', () => {
    renderProvider();

    act(() => {
      ctx.setSelectedGroupId('g-7');
      ctx.setSelectedGroupName('Equipo');
    });
    expect(localStorage.getItem('selectedGroupId')).toBe('g-7');
    expect(localStorage.getItem('selectedGroupName')).toBe('Equipo');

    act(() => ctx.clearGroupState());
    expect(localStorage.getItem('selectedGroupId')).toBeNull();
    expect(localStorage.getItem('selectedGroupName')).toBeNull();
    expect(screen.getByTestId('group')).toHaveTextContent('none|');
  });

  it('refreshGroups loads the current user groups into the context', async () => {
    localStorage.setItem('userId', 'u-1');
    api.get.mockResolvedValue({ groups: [{ gid: 'g1', name: 'Uno' }] });
    renderProvider();

    let list;
    await act(async () => { list = await ctx.refreshGroups(); });

    expect(api.get).toHaveBeenCalledWith('/api/groups/user-groups?uid=u-1', { signal: undefined });
    expect(list).toEqual([{ gid: 'g1', name: 'Uno' }]);
    expect(ctx.groups).toEqual([{ gid: 'g1', name: 'Uno' }]);
  });

  it('a stored group the user no longer has falls back to their first group', async () => {
    localStorage.setItem('userId', 'u-1');
    localStorage.setItem('selectedGroupId', 'gone');
    localStorage.setItem('selectedGroupName', 'Deleted group');
    api.get.mockResolvedValue({ groups: [{ gid: 'g1', name: 'Uno' }, { gid: 'g2', name: 'Dos' }] });
    renderProvider();

    await act(async () => { await ctx.refreshGroups(); });

    expect(screen.getByTestId('group')).toHaveTextContent('g1|Uno');
    expect(localStorage.getItem('selectedGroupId')).toBe('g1');
  });

  it('with no groups left the stale selection is cleared', async () => {
    localStorage.setItem('userId', 'u-1');
    localStorage.setItem('selectedGroupId', 'gone');
    localStorage.setItem('selectedGroupName', 'Deleted group');
    api.get.mockResolvedValue({ groups: [] });
    renderProvider();

    await act(async () => { await ctx.refreshGroups(); });

    expect(screen.getByTestId('group')).toHaveTextContent('none|');
    expect(localStorage.getItem('selectedGroupId')).toBeNull();
  });

  it('a group the user still has stays selected (ids compared without case)', async () => {
    localStorage.setItem('userId', 'u-1');
    localStorage.setItem('selectedGroupId', 'abc-def');
    localStorage.setItem('selectedGroupName', 'Mine');
    api.get.mockResolvedValue({ groups: [{ gid: 'g1', name: 'Uno' }, { gid: 'ABC-DEF', name: 'Mine' }] });
    renderProvider();

    await act(async () => { await ctx.refreshGroups(); });

    expect(screen.getByTestId('group')).toHaveTextContent('abc-def|Mine');
  });

  describe('another tab picks a group', () => {
    const fromAnotherTab = (key, value) => {
      localStorage.setItem(key, value);
      act(() => {
        window.dispatchEvent(new StorageEvent('storage', { key, newValue: value, storageArea: localStorage }));
      });
    };

    it('a tab without a group takes it, name included', () => {
      renderProvider();
      fromAnotherTab('selectedGroupId', 'g-7');
      fromAnotherTab('selectedGroupName', 'Equipo 7');
      expect(screen.getByTestId('group')).toHaveTextContent('g-7|Equipo 7');
    });

    it('a tab that has a group keeps its own', () => {
      localStorage.setItem('selectedGroupId', 'g-1');
      localStorage.setItem('selectedGroupName', 'Mine');
      renderProvider();
      fromAnotherTab('selectedGroupId', 'g-7');
      fromAnotherTab('selectedGroupName', 'Equipo 7');
      expect(screen.getByTestId('group')).toHaveTextContent('g-1|Mine');
    });

    it('a tab in «New project» stays without a group until it picks one itself', () => {
      localStorage.setItem('selectedGroupId', 'g-1');
      renderProvider();
      act(() => ctx.startNewProject());
      fromAnotherTab('selectedGroupId', 'g-7');
      fromAnotherTab('selectedGroupName', 'Equipo 7');
      expect(screen.getByTestId('group')).toHaveTextContent('none|');

      act(() => ctx.setSelectedGroupId('g-2'));
      act(() => ctx.setSelectedGroupId(null));
      fromAnotherTab('selectedGroupId', 'g-7');
      expect(screen.getByTestId('group')).toHaveTextContent('g-7|');
    });
  });

  it('a group picked while the list loads is kept even if that list does not have it yet', async () => {
    localStorage.setItem('userId', 'u-1');
    localStorage.setItem('selectedGroupId', 'g1');
    let resolve;
    api.get.mockReturnValue(new Promise((r) => { resolve = r; }));
    renderProvider();

    let pending;
    act(() => { pending = ctx.refreshGroups(); });
    act(() => {
      ctx.setSelectedGroupId('g-new');
      ctx.setSelectedGroupName('Just created');
    });
    await act(async () => {
      resolve({ groups: [{ gid: 'g1', name: 'Uno' }] });
      await pending;
    });

    expect(screen.getByTestId('group')).toHaveTextContent('g-new|Just created');
  });
});
