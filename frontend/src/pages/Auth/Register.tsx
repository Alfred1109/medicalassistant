import React from 'react';
import { Alert, Box, Button, Typography } from '@mui/material';
import { Link, Navigate } from 'react-router-dom';
import { useSelector } from 'react-redux';
import type { RootState } from '../../store';
import { useInterface } from '../../interface/InterfaceProvider';

const Register: React.FC = () => {
  const { mode, registrationUrl } = useSelector((state: RootState) => state.auth);
  const { text } = useInterface();

  // Keep the historical route, but legacy mode has no local registration flow.
  if (mode !== 'oidc') return <Navigate to="/auth/login" replace />;

  return <Box>
    <Typography component="h1" variant="h5" fontWeight={700} gutterBottom>{text('创建康复平台账号', 'Create a RehabAssist account')}</Typography>
    <Typography variant="body2" color="text.secondary" sx={{ mb: 2.5 }}>
      {text('康复平台与问卷系统共用此账号。', 'RehabAssist and the questionnaire system share this account.')}
    </Typography>
    {registrationUrl ? <Button href={registrationUrl} variant="contained" fullWidth sx={{ minHeight: 46 }}>
      {text('前往注册', 'Continue to registration')}
    </Button> : <Alert severity="info">{text('统一注册入口暂不可用，请先前往统一登录。', 'Registration is currently unavailable. Continue to sign in instead.')}</Alert>}
    <Box sx={{ mt: 1, display: 'flex', justifyContent: 'center', alignItems: 'center', flexWrap: 'wrap' }}>
      <Typography variant="body2" color="text.secondary">{text('已有统一账号？', 'Already have an account?')}</Typography>
      <Button component={Link} to="/auth/login" sx={{ minHeight: 40 }}>{text('返回登录', 'Back to sign in')}</Button>
    </Box>
  </Box>;
};

export default Register;
