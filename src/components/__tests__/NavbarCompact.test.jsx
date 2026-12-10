import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import Navbar, { COMPACT_NAV_QUERY } from '../Navbar';
import { GroupContext } from '../GroupContext';

const LINKS = ['Home', 'Tasks', 'Calendar', 'Milestones', 'Groups', 'Analytics', 'GitHub', 'AI Bot'];

// jsdom has no layout: say which width the window has through matchMedia.
const setWindowWidth = (width) => {
  window.matchMedia = jest.fn().mockImplementation((query) => ({
    matches: query === COMPACT_NAV_QUERY && width < 1366,
    media: query,
    onchange: null,
    addListener: jest.fn(),
    removeListener: jest.fn(),
    addEventListener: jest.fn(),
    removeEventListener: jest.fn(),
    dispatchEvent: jest.fn(),
  }));
};

const Where = () => <div data-testid="where">{useLocation().pathname}</div>;

const showNavbar = (onLogout = jest.fn()) => {
  render(
    <MemoryRouter initialEntries={['/calendar']}>
      <GroupContext.Provider value={{ groups: [], refreshGroups: jest.fn().mockResolvedValue([]) }}>
        <Navbar user={{ uid: 'u1', name: 'ana' }} onLogout={onLogout} />
        <Routes>
          <Route path="*" element={<Where />} />
        </Routes>
      </GroupContext.Provider>
    </MemoryRouter>
  );
  return onLogout;
};

describe('Navbar on a narrow screen', () => {
  const originalMatchMedia = window.matchMedia;
  afterEach(() => {
    window.matchMedia = originalMatchMedia;
  });

  it('a phone gets one menu button instead of a row that overflows', () => {
    setWindowWidth(375);
    showNavbar();

    expect(screen.queryByRole('link', { name: 'Tasks' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'ana' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }));
    const menu = screen.getByRole('menu');
    expect(within(menu).getAllByRole('menuitem').slice(0, LINKS.length).map((item) => item.textContent)).toEqual(LINKS);
    expect(within(menu).getByRole('menuitem', { name: 'Calendar' })).toHaveAttribute('aria-current', 'page');
    expect(within(menu).getByText('ana')).toBeInTheDocument();
  });

  it('a link in the menu opens its page and closes the menu', () => {
    setWindowWidth(375);
    showNavbar();

    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Tasks' }));
    expect(screen.getByTestId('where')).toHaveTextContent('/tasks');
    expect(screen.getByRole('button', { name: 'Open menu' })).toHaveAttribute('aria-expanded', 'false');
  });

  it('Logout is in the same menu', () => {
    setWindowWidth(375);
    const onLogout = showNavbar();

    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Logout' }));
    expect(onLogout).toHaveBeenCalledTimes(1);
  });

  it('a laptop at 1280px still gets the menu: the row no longer fits', () => {
    setWindowWidth(1280);
    showNavbar();
    expect(screen.getByRole('button', { name: 'Open menu' })).toBeInTheDocument();
  });

  it('a wide screen keeps the row of links and the user menu', () => {
    setWindowWidth(1440);
    showNavbar();

    LINKS.forEach((label) => expect(screen.getByRole('link', { name: label })).toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'ana' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Open menu' })).not.toBeInTheDocument();
  });
});
