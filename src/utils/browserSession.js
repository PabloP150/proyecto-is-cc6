// Tells a new browser session from a new tab of the one already open.
//
// The login lives in localStorage, which every tab shares and which outlives the browser. A
// session cookie with no expiry is shared by every tab too, but the browser drops it when it
// closes: so a tab that finds it continues a session another tab started (keep the login), and a
// tab that does not is the first of a new browser session (start logged out).
// sessionStorage keeps the old per-tab mark, so reloading a tab never logs it out.

export const SESSION_COOKIE = 'taskmate_session';
const TAB_KEY = 'sessionStarted';

const hasSessionCookie = () => document.cookie
  .split(';')
  .some((part) => part.trim().startsWith(`${SESSION_COOKIE}=`));

const markSession = () => {
  const secure = window.location.protocol === 'https:' ? '; Secure' : '';
  document.cookie = `${SESSION_COOKIE}=1; path=/; SameSite=Strict${secure}`;
  sessionStorage.setItem(TAB_KEY, 'true');
};

// true when this tab continues the browser session (a reload, or another tab of it); marks the
// session either way. Storage or cookies being unavailable counts as a new session.
export const continueBrowserSession = () => {
  try {
    const continuing = Boolean(sessionStorage.getItem(TAB_KEY)) || hasSessionCookie();
    markSession();
    return continuing;
  } catch {
    return false;
  }
};
