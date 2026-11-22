import React from 'react';
import { Alert, Box, Button, Typography } from '@mui/material';
import { Navigate } from 'react-router-dom';
import { useSelector } from 'react-redux';
import type { RootState } from '../../store';
import { useInterface } from '../../interface/InterfaceProvider';

const Register: React.FC = () => {
  const { mode, loginUrl, registrationUrl } = useSelector((state: RootState) => state.auth);
  const { text } = useInterface();

  // Keep the historical route, but legacy mode has no local registration flow.
  if (mode !== 'oidc') return <Navigate to="/auth/login" replace />;

  return <Box sx={{ textAlign: 'center' }}>
    <Typography component="h1" variant="h5" gutterBottom>{text('注册统一账号', 'Register a OneID account')}</Typography>
    <Typography color="text.secondary" sx={{ mb: 2 }}>{text('验证邮箱并创建统一账号，完成后回到康复系统登录。', 'Verify your email and create a OneID account, then return to Rehabman to sign in.')}</Typography>
    {registrationUrl ? <Button href={registrationUrl} target="_blank" rel="noopener noreferrer" variant="contained" fullWidth>
      {text('前往统一注册', 'Continue to registration')}
    </Button> : <Alert severity="info">{text('统一注册入口暂不可用，请先前往统一登录。', 'Registration is currently unavailable. Continue to sign in instead.')}</Alert>}
    <Button fullWidth sx={{ mt: 1 }} disabled={!loginUrl} onClick={() => { if (loginUrl) window.location.assign(loginUrl); }}>{text('前往统一登录', 'Continue to sign in')}</Button>
  </Box>;
};

export default Register;
