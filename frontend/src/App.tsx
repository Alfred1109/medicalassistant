import React from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { Outlet, useLocation } from 'react-router-dom';
import { RootState, AppDispatch } from './store';
import { checkAuthStatus } from './store/slices/authSlice';
import { closeSnackbar } from './store/slices/uiSlice';
import { Snackbar, Alert, Box, Button } from '@mui/material';
import { LoadingFallback } from './routes';
import { useInterface } from './interface/InterfaceProvider';
import { DraftExitProvider } from './components/Layout/DraftExitGuard';

const App: React.FC = () => {
  const { text } = useInterface();
  const dispatch = useDispatch<AppDispatch>();
  const isHome = useLocation().pathname === '/';
  const { checking, token, mode, error } = useSelector((state: RootState) => state.auth);
  const { snackbar } = useSelector((state: RootState) => state.ui);

  React.useEffect(() => {
    dispatch(checkAuthStatus());
  }, [dispatch, token]);

  if (checking && !isHome) return <LoadingFallback />;
  if (!mode && !isHome) {
    return <Box sx={{ p: 3 }}><Alert severity="error">{error || text('登录配置加载失败', 'Sign-in configuration could not load')}</Alert>
      <Button onClick={() => dispatch(checkAuthStatus())}>{text('重新连接', 'Reconnect')}</Button></Box>;
  }

  return (
    <>
      <DraftExitProvider>
        <React.Suspense fallback={<LoadingFallback />}>
          <Outlet />
        </React.Suspense>
      </DraftExitProvider>
      <Snackbar
        open={snackbar.open}
        autoHideDuration={snackbar.duration || 6000}
        onClose={() => dispatch(closeSnackbar())}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      >
        <Alert
          onClose={() => dispatch(closeSnackbar())}
          severity={snackbar.severity || 'info'}
          variant="filled"
          sx={{ width: '100%' }}
        >
          {snackbar.message}
        </Alert>
      </Snackbar>
    </>
  );
};

export default App;
