import React from 'react';
import { Link, Outlet } from 'react-router-dom';
import { alpha, Button, Container, Box, Paper, Typography } from '@mui/material';
import { useInterface } from '../../interface/InterfaceProvider';
import LanguageSwitch from '../../interface/LanguageSwitch';
import { Add, ArrowBack } from '@mui/icons-material';

const AuthPage: React.FC = () => {
  const { text } = useInterface();

  return (
    <Box component="main" sx={(theme) => ({
      minHeight: '100dvh',
      display: 'grid',
      placeItems: 'center',
      background: `radial-gradient(ellipse at 15% 0%, ${alpha(theme.palette.primary.main, 0.12)}, transparent 55%), ${theme.palette.background.default}`,
    })}>
      <Container maxWidth={false} sx={{ width: '100%', maxWidth: 472, px: { xs: '14px', sm: '20px' }, py: { xs: '16px', sm: '24px' } }}>
        <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 1.5 }}>
          <Button component={Link} to="/" color="inherit" size="small" startIcon={<ArrowBack />} sx={{ minHeight: 40 }}>
            {text('返回首页', 'Back to home')}
          </Button>
          <LanguageSwitch />
        </Box>
        <Paper variant="outlined" sx={{
          p: { xs: '22px', sm: '34px' },
          borderRadius: '20px',
          borderColor: 'divider',
          boxShadow: '0 16px 48px rgba(27, 49, 80, 0.05)',
          '& .MuiTypography-h5': { fontSize: 26, letterSpacing: '-0.4px', lineHeight: 1.3, color: '#172033' },
          '& .MuiButton-contained, & .MuiButton-outlined': { borderRadius: '10px', minHeight: 48, fontWeight: 650, fontSize: 15 },
        }}>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.25, mb: 2.5 }}>
            <Box sx={(theme) => ({
              width: 32, height: 32, borderRadius: '10px', display: 'grid', placeItems: 'center',
              color: theme.palette.mode === 'dark' ? 'primary.light' : 'primary.dark',
              bgcolor: alpha(theme.palette.primary.main, 0.12),
            })}>
              <Add aria-hidden="true" sx={{ fontSize: 22 }} />
            </Box>
            <Typography component="span" variant="body2" fontWeight={700}>
              RehabAssist · {text('康复平台', 'Rehabilitation Platform')}
            </Typography>
          </Box>
          <Outlet />
        </Paper>
      </Container>
    </Box>
  );
};

export default AuthPage;
