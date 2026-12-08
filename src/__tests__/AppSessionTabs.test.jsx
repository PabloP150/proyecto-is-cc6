import { act, render, screen } from '@testing-library/react';
import App from '../App';
import { SESSION_COOKIE } from '../utils/browserSession';

jest.mock('../components/HomePage', () => ({
  __esModule: true,
  default: () => <div>Inicio (mock)</div>,
}));
jest.mock('../components/Login', () => ({
  __esModule: true,
  default: () => <div>Login (mock)</div>,
}));
jest.mock('../components/Navbar', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('../components/realtime/CicdNotifications', () => ({
  __esModule: true,
  default: () => null,
}));

const ANA = { uid: 'u1', name: 'ana', token: 'jwt' };

const clearCookie = () => {
  document.cookie = `${SESSION_COOKIE}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`;
};

const storeLogin = (user = ANA) => {
  localStorage.setItem('user', JSON.stringify(user));
  localStorage.setItem('token', user.token);
  localStorage.setItem('userId', user.uid);
};

// What another tab's write looks like to this one.
const fromAnotherTab = (key, newValue) => {
  act(() => {
    window.dispatchEvent(new StorageEvent('storage', { key, newValue, storageArea: localStorage }));
  });
};

describe('App — one login for every tab of the browser', () => {
  beforeEach(() => {
    sessionStorage.clear();
    localStorage.clear();
    clearCookie();
    window.history.pushState({}, '', '/home');
  });

  it('the first tab of a new browser session starts logged out', async () => {
    storeLogin();
    render(<App />);
    expect(await screen.findByText('Login (mock)')).toBeInTheDocument();
    expect(localStorage.getItem('token')).toBeNull();
    expect(document.cookie).toContain(`${SESSION_COOKIE}=1`);
  });

  it('a new tab of the open session keeps the login instead of logging out the others', async () => {
    document.cookie = `${SESSION_COOKIE}=1; path=/`; // set by the tab already open
    storeLogin();
    render(<App />);
    expect(await screen.findByText('Inicio (mock)')).toBeInTheDocument();
    expect(localStorage.getItem('token')).toBe('jwt');
    expect(sessionStorage.getItem('sessionStarted')).toBe('true');
  });

  it('logging out in another tab logs this one out too', async () => {
    document.cookie = `${SESSION_COOKIE}=1; path=/`;
    storeLogin();
    render(<App />);
    expect(await screen.findByText('Inicio (mock)')).toBeInTheDocument();

    localStorage.clear();
    fromAnotherTab('user', null);
    expect(await screen.findByText('Login (mock)')).toBeInTheDocument();
    expect(window.location.pathname).toBe('/');
  });

  it('logging in in another tab logs this one in too', async () => {
    window.history.pushState({}, '', '/');
    render(<App />);
    expect(await screen.findByText('Login (mock)')).toBeInTheDocument();

    storeLogin();
    fromAnotherTab('user', JSON.stringify(ANA));
    expect(await screen.findByText('Inicio (mock)')).toBeInTheDocument();
  });

  it('ignores the other keys another tab writes', async () => {
    document.cookie = `${SESSION_COOKIE}=1; path=/`;
    storeLogin();
    render(<App />);
    expect(await screen.findByText('Inicio (mock)')).toBeInTheDocument();

    fromAnotherTab('selectedGroupId', 'g2');
    expect(screen.getByText('Inicio (mock)')).toBeInTheDocument();
  });
});
