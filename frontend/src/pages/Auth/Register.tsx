import React from 'react';
import { Alert, Box, Button, Stack, Typography } from '@mui/material';
import { alpha } from '@mui/material/styles';
import { ArrowForward, PersonAddOutlined } from '@mui/icons-material';
import { Link, Navigate } from 'react-router-dom';
import { useSelector } from 'react-redux';
import type { RootState } from '../../store';
import { useInterface } from '../../interface/InterfaceProvider';

const Register: React.FC = () => {
  const { mode, registrationUrl } = useSelector((state: RootState) => state.auth);
  const { text } = useInterface();

  // Keep the historical route, but legacy mode has no local registration flow.
  if (mode !== 'oidc') return <Navigate to="/auth/login" replace />;

  return (
    <Stack spacing={2.5}>
      <Box>
        <Box
          sx={(theme) => ({
            display: 'inline-flex',
            alignItems: 'center',
            gap: 0.75,
            px: 1.25,
            py: 0.5,
            mb: 1.5,
            borderRadius: '999px',
            bgcolor: alpha(theme.palette.primary.main, 0.1),
            color: theme.palette.mode === 'dark' ? 'primary.light' : 'primary.dark',
            fontSize: '0.75rem',
            fontWeight: 600,
          })}
        >
          <PersonAddOutlined sx={{ fontSize: 15 }} />
          <span>{text('OneID 账号注册', 'OneID Registration')}</span>
        </Box>
        <Typography component="h1" variant="h5" fontWeight={700} gutterBottom>
          {text('创建康复平台账号', 'Create a RehabAssist account')}
        </Typography>
        <Typography variant="body2" color="text.secondary" sx={{ lineHeight: 1.65 }}>
          {text('康复平台与问卷系统共用此账号。', 'RehabAssist and the questionnaire system share this account.')}
        </Typography>
      </Box>

      {registrationUrl ? (
        <Button
          href={registrationUrl}
          variant="contained"
          fullWidth
          endIcon={<ArrowForward />}
          sx={{ minHeight: 48, boxShadow: '0 8px 20px rgba(37, 99, 235, 0.2)' }}
        >
          {text('前往注册', 'Continue to registration')}
        </Button>
      ) : (
        <Alert severity="info" sx={{ borderRadius: '12px' }}>
          {text('统一注册入口暂不可用，请先前往统一登录。', 'Registration is currently unavailable. Continue to sign in instead.')}
        </Alert>
      )}

      <Box sx={{ display: 'flex', justifyContent: 'center', alignItems: 'center', flexWrap: 'wrap', gap: 0.5 }}>
        <Typography variant="body2" color="text.secondary">
          {text('已有统一账号？', 'Already have an account?')}
        </Typography>
        <Button component={Link} to="/auth/login" sx={{ minHeight: 40, fontWeight: 600 }}>
          {text('返回登录', 'Back to sign in')}
        </Button>
      </Box>
    </Stack>
  );
};

export default Register;
