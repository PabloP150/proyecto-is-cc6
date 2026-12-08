import { lazy, Suspense, useCallback, useContext, useEffect, useState } from 'react';
import { Navigate, Route, BrowserRouter as Router, Routes, useNavigate } from 'react-router-dom';
import { Box, CircularProgress } from '@mui/material';
import { UNAUTHORIZED_EVENT } from './api/client';
import { GroupContext, GroupProvider } from './components/GroupContext';
import { RealtimeProvider } from './components/realtime/RealtimeContext';
import { ThemeProvider } from './theme';
import { continueBrowserSession } from './utils/browserSession';

const AnalyticsDashboard = lazy(() => import('./components/AnalyticsDashboard'));
const BlockDiagram = lazy(() => import('./components/BlockDiagram'));
const CalendarView = lazy(() => import('./components/CalendarView'));
const CicdNotifications = lazy(() => import('./components/realtime/CicdNotifications'));
const ChatPage = lazy(() => import('./components/ChatPage'));
const GitHubPage = lazy(() => import('./components/github/GitHubPage'));
const GroupsView = lazy(() => import('./components/GroupsView'));
const HomePage = lazy(() => import('./components/HomePage'));
const Login = lazy(() => import('./components/Login'));
const Navbar = lazy(() => import('./components/Navbar'));
const Recordatorios = lazy(() => import('./components/Recordatorios'));
const Register = lazy(() => import('./components/Register'));

const SESSION_KEYS = ['user', 'token', 'userId', 'selectedGroupId', 'selectedGroupName', 'showGroupDetails'];

const clearStoredSession = () => {
  try {
    SESSION_KEYS.forEach((key) => localStorage.removeItem(key));
  } catch {
    // Storage unavailable: nothing persisted to clear.
  }
};

const parseUser = (value) => {
  try {
    return value ? JSON.parse(value) : null;
  } catch {
    return null;
  }
};

// Runs before GroupProvider reads storage, so a brand-new browser session starts logged out, while
// a reload or a new tab of the open session keeps both the user and the selected group.
const restoreSession = () => {
  if (!continueBrowserSession()) {
    clearStoredSession();
    return null;
  }
  try {
    return parseUser(localStorage.getItem('user'));
  } catch {
    return null;
  }
};

const PageLoader = () => (
  <Box sx={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: '100vh' }}>
    <CircularProgress />
  </Box>
);

function AppRoutes({ user, setUser }) {
  const navigate = useNavigate();
  const { clearGroupState } = useContext(GroupContext);

  const handleLogin = useCallback((userData) => {
    setUser(userData);
    localStorage.setItem('user', JSON.stringify(userData));
  }, [setUser]);

  const handleLogout = useCallback(() => {
    setUser(null);
    clearStoredSession();
    clearGroupState();
  }, [setUser, clearGroupState]);

  useEffect(() => {
    const onUnauthorized = () => {
      handleLogout();
      navigate('/', { replace: true });
    };
    window.addEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
  }, [handleLogout, navigate]);

  // Every tab shares one login: logging out (or in as someone else) in one tab does the same in
  // the others, instead of leaving them on a token that is gone.
  useEffect(() => {
    const onStorage = (event) => {
      if (event.storageArea !== localStorage || (event.key !== 'user' && event.key !== null)) return;
      const next = event.key === null ? null : parseUser(event.newValue);
      if (!next) {
        if (!user) return;
        setUser(null);
        clearGroupState();
        navigate('/', { replace: true });
        return;
      }
      if (user && user.uid === next.uid && JSON.stringify(user) === event.newValue) return;
      if (user && user.uid !== next.uid) clearGroupState();
      setUser(next);
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [user, setUser, clearGroupState, navigate]);

  return (
    <RealtimeProvider user={user}>
      <Suspense fallback={<PageLoader />}>
        {user && <Navbar user={user} onLogout={handleLogout} />}
        {user && <CicdNotifications />}
        <Routes>
          <Route path="/" element={user ? <Navigate to="/home" /> : <Login onLogin={handleLogin} />} />
          <Route path="/register" element={user ? <Navigate to="/home" replace /> : <Register />} />
          <Route path="/home" element={user ? <HomePage /> : <Navigate to="/" />} />
          <Route path="/calendar" element={user ? <CalendarView /> : <Navigate to="/" />} />
          <Route path="/block-diagram" element={user ? <BlockDiagram className='block-diagram' /> : <Navigate to="/" />} />
          {/* Old addresses with no link in the app: the milestones graph lives in /block-diagram, groups are created in /groups. */}
          <Route path="/flow" element={<Navigate to={user ? '/block-diagram' : '/'} replace />} />
          <Route path="/tasks" element={user ? <Recordatorios /> : <Navigate to="/" />} />
          <Route path="/create-group" element={<Navigate to={user ? '/groups' : '/'} replace />} />
          <Route path="/groups" element={user ? <GroupsView /> : <Navigate to="/" />} />
          <Route path="/chat" element={user ? <ChatPage /> : <Navigate to="/" />} />
          <Route path="/analytics" element={user ? <AnalyticsDashboard /> : <Navigate to="/" />} />
          <Route path="/github" element={user ? <GitHubPage /> : <Navigate to="/" />} />
          <Route path="*" element={<Navigate to={user ? '/home' : '/'} replace />} />
        </Routes>
      </Suspense>
    </RealtimeProvider>
  );
}

function App() {
  const [user, setUser] = useState(restoreSession);

  return (
    <ThemeProvider>
      <GroupProvider>
        <Router>
            {/* Animated Background Layer */}
            <Box
              sx={{
                position: 'fixed',
                top: 0,
                left: 0,
                right: 0,
                bottom: 0,
                zIndex: -2,
                background: 'linear-gradient(135deg, #0f172a 0%, #1e293b 50%, #334155 100%)',
              }}
            />

            {/* Simple Radial Gradient Overlays */}
            <Box
              sx={{
                position: 'fixed',
                top: 0,
                left: 0,
                right: 0,
                bottom: 0,
                zIndex: -1,
                background: `
                  radial-gradient(circle at 20% 80%, rgba(59, 130, 246, 0.2) 0%, transparent 50%),
                  radial-gradient(circle at 80% 20%, rgba(245, 158, 11, 0.15) 0%, transparent 50%)
                `,
              }}
            />
            <AppRoutes user={user} setUser={setUser} />
        </Router>
      </GroupProvider>
    </ThemeProvider>
  );
}

export default App;
