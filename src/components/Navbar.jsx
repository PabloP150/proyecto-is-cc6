import ArrowDropDownIcon from '@mui/icons-material/ArrowDropDown';
import MenuIcon from '@mui/icons-material/Menu';
import {
  AppBar,
  Box,
  Button,
  Divider,
  IconButton,
  ListItemText,
  Menu,
  MenuItem,
  Toolbar,
  Typography,
  useMediaQuery
} from '@mui/material';
import { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import NavGroupSelector from './NavGroupSelector';

const NAV_ITEMS = [
  { path: '/home', label: 'Home' },
  { path: '/tasks', label: 'Tasks' },
  { path: '/calendar', label: 'Calendar' },
  { path: '/block-diagram', label: 'Milestones' },
  { path: '/groups', label: 'Groups' },
  { path: '/analytics', label: 'Analytics' },
  { path: '/github', label: 'GitHub' },
  { path: '/chat', label: 'AI Bot' },
];

// Below this width the eight links, the group and the user's name no longer fit in one row (the
// links alone take ~765px; at 1280px the group's name was already cut to ~120px), so they move into
// one menu.
export const COMPACT_NAV_QUERY = '(max-width: 1365.95px)';

const menuSx = {
  '& .MuiPaper-root': {
    background: 'rgba(30, 58, 138, 0.9)',
    backdropFilter: 'blur(20px)',
    border: '1px solid rgba(59, 130, 246, 0.3)',
    borderRadius: (theme) => theme.shape.borderRadius,
    boxShadow: '0 8px 32px 0 rgba(30, 58, 138, 0.5)',
    mt: 1,
  },
  '& .MuiMenuItem-root': {
    color: 'text.primary',
    padding: (theme) => theme.spacing(1.5, 2),
    borderRadius: (theme) => theme.shape.borderRadius - 2,
    margin: (theme) => theme.spacing(0.5),
    transition: 'all 0.2s ease',

    '&:hover': {
      background: 'rgba(59, 130, 246, 0.2)',
      transform: 'translateX(4px)',
    }
  }
};

const Navbar = ({ user, onLogout }) => {
  const [anchorEl, setAnchorEl] = useState(null);
  const [navAnchorEl, setNavAnchorEl] = useState(null);
  const location = useLocation();
  const compact = useMediaQuery(COMPACT_NAV_QUERY);

  const handleClick = (event) => {
    setAnchorEl(event.currentTarget);
  };

  const handleClose = () => {
    setAnchorEl(null);
  };

  const closeNavMenu = () => setNavAnchorEl(null);

  const isActiveRoute = (path) => {
    return location.pathname === path;
  };

  return (
    <AppBar
      position="sticky"
      sx={{
        background: 'rgba(30, 58, 138, 0.1)',
        backdropFilter: 'blur(20px)',
        borderBottom: '1px solid rgba(59, 130, 246, 0.2)',
        boxShadow: '0 8px 32px 0 rgba(30, 58, 138, 0.3)',
        transition: 'all 0.3s ease',
        '&:hover': {
          background: 'rgba(30, 58, 138, 0.15)',
          borderBottomColor: 'rgba(59, 130, 246, 0.3)',
        }
      }}
      elevation={0}
    >
      <Toolbar sx={{
        justifyContent: 'space-between',
        padding: (theme) => (compact ? theme.spacing(1, 1.5) : theme.spacing(1, 3)),
        minHeight: compact ? '64px' : '72px',
      }}>
        <Typography 
          variant="h4" 
          component={Link}
          to="/home"
          sx={{ 
            fontWeight: 'bold',
            fontSize: compact ? '1.6rem' : '2.5rem',
            letterSpacing: '1px',
            color: 'text.primary',
            textDecoration: 'none',
            background: 'linear-gradient(135deg, #3b82f6 0%, #f59e0b 100%)',
            backgroundClip: 'text',
            WebkitBackgroundClip: 'text',
            WebkitTextFillColor: 'transparent',
            transition: 'all 0.3s ease',
            '&:hover': {
              transform: 'scale(1.05)',
              filter: 'brightness(1.1)',
            }
          }}
        >
          TaskMate
        </Typography>
        {user && <NavGroupSelector />}
        {compact ? (
          <Box sx={{ display: 'flex', justifyContent: 'flex-end', flexGrow: 1 }}>
            <IconButton
              onClick={(event) => setNavAnchorEl(event.currentTarget)}
              aria-label="Open menu"
              aria-haspopup="menu"
              aria-controls={navAnchorEl ? 'nav-menu' : undefined}
              aria-expanded={Boolean(navAnchorEl)}
              sx={{
                color: 'text.primary',
                background: 'rgba(59, 130, 246, 0.15)',
                border: '1px solid rgba(59, 130, 246, 0.3)',
                borderRadius: (theme) => theme.shape.borderRadius,
              }}
            >
              <MenuIcon />
            </IconButton>
            <Menu
              id="nav-menu"
              anchorEl={navAnchorEl}
              open={Boolean(navAnchorEl)}
              onClose={closeNavMenu}
              anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
              transformOrigin={{ vertical: 'top', horizontal: 'right' }}
              sx={menuSx}
            >
              {NAV_ITEMS.map(({ path, label }) => (
                <MenuItem
                  key={path}
                  component={Link}
                  to={path}
                  selected={isActiveRoute(path)}
                  aria-current={isActiveRoute(path) ? 'page' : undefined}
                  onClick={closeNavMenu}
                >
                  {label}
                </MenuItem>
              ))}
              {user && <Divider sx={{ borderColor: 'rgba(255, 255, 255, 0.15)' }} />}
              {user && (
                <MenuItem disabled sx={{ '&.Mui-disabled': { opacity: 0.8 } }}>
                  <ListItemText primary={user.name} secondary="Signed in" primaryTypographyProps={{ noWrap: true }} />
                </MenuItem>
              )}
              {user && (
                <MenuItem onClick={() => { closeNavMenu(); onLogout(); }}>
                  Logout
                </MenuItem>
              )}
            </Menu>
          </Box>
        ) : (
        <Box sx={{
          display: 'flex',
          justifyContent: 'right',
          flexGrow: 1,
          gap: 1,
        }}>
          {NAV_ITEMS.map(({ path, label }) => (
            <Button
              key={path}
              component={Link}
              to={path}
              sx={{
                color: 'text.primary',
                position: 'relative',
                padding: (theme) => theme.spacing(1, 2),
                borderRadius: (theme) => theme.shape.borderRadius,
                transition: 'all 0.3s ease',
                fontWeight: 600,
                fontSize: '0.875rem',
                letterSpacing: '0.5px',
                whiteSpace: 'nowrap', // «AI Bot» used to wrap into two lines
                background: isActiveRoute(path) 
                  ? 'rgba(59, 130, 246, 0.2)' 
                  : 'transparent',
                border: isActiveRoute(path) 
                  ? '1px solid rgba(59, 130, 246, 0.4)' 
                  : '1px solid transparent',
                
                '&::after': {
                  content: '""',
                  position: 'absolute',
                  width: '0',
                  height: '2px',
                  bottom: 0,
                  left: '50%',
                  background: 'linear-gradient(90deg, #3b82f6, #f59e0b)',
                  transition: 'all 0.3s ease',
                  borderRadius: '1px',
                },
                
                '&:hover': {
                  background: 'rgba(255, 255, 255, 0.1)',
                  backdropFilter: 'blur(10px)',
                  transform: 'translateY(-1px)',
                  boxShadow: '0 4px 12px 0 rgba(59, 130, 246, 0.3)',
                  
                  '&::after': {
                    width: '100%',
                    left: 0,
                  }
                },
                
                '&:active': {
                  transform: 'translateY(0)',
                }
              }}
            >
              {label}
            </Button>
          ))}
        </Box>
        )}

        {user && !compact && (
          <Box sx={{ flexGrow: 0 }}>
            <Button
              onClick={handleClick}
              endIcon={<ArrowDropDownIcon />}
              sx={{
                maxWidth: 220,
                color: 'text.primary',
                background: 'rgba(59, 130, 246, 0.15)',
                border: '1px solid rgba(59, 130, 246, 0.3)',
                borderRadius: (theme) => theme.shape.borderRadius,
                padding: (theme) => theme.spacing(1, 2),
                transition: 'all 0.3s ease',
                fontWeight: 600,
                backdropFilter: 'blur(10px)',
                
                '&:hover': {
                  background: 'rgba(59, 130, 246, 0.25)',
                  borderColor: 'rgba(59, 130, 246, 0.5)',
                  transform: 'translateY(-1px)',
                  boxShadow: '0 4px 12px 0 rgba(59, 130, 246, 0.4)',
                },
                
                '&:active': {
                  transform: 'translateY(0)',
                }
              }}
            >
              <Typography component="span" noWrap sx={{ font: 'inherit' }}>
                {user.name}
              </Typography>
            </Button>
            <Menu
              anchorEl={anchorEl}
              open={Boolean(anchorEl)}
              onClose={handleClose}
              sx={menuSx}
            >
              <MenuItem onClick={() => { handleClose(); onLogout(); }}>
                Logout
              </MenuItem>
            </Menu>
          </Box>
        )}
      </Toolbar>
    </AppBar>
  );
};

export default Navbar;
