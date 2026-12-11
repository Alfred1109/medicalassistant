import React from 'react';
import { Link, Outlet } from 'react-router-dom';
import { alpha, Button, Container, Box, Paper, Typography } from '@mui/material';
import { useInterface } from '../../interface/InterfaceProvider';
import LanguageSwitch from '../../interface/LanguageSwitch';
import { ArrowBack, MonitorHeartOutlined } from '@mui/icons-material';

const AuthPage: React.FC = () => {
  const { text } = useInterface();

  return (
    <Box
      component="main"
      sx={(theme) => {
        const isDark = theme.palette.mode === 'dark';
        return {
          minHeight: '100dvh',
          display: 'grid',
          placeItems: 'center',
          overflowX: 'clip',
          background: isDark
            ? `radial-gradient(ellipse 80% 55% at 15% 0%, ${alpha(theme.palette.primary.main, 0.2)}, transparent 60%), radial-gradient(ellipse 60% 50% at 88% 95%, ${alpha(theme.palette.secondary.main, 0.14)}, transparent 55%), ${theme.palette.background.default}`
            : `radial-gradient(ellipse 80% 55% at 15% 0%, ${alpha(theme.palette.primary.main, 0.14)}, transparent 60%), radial-gradient(ellipse 55% 45% at 88% 95%, ${alpha(theme.palette.secondary.main, 0.1)}, transparent 55%), #f4f7fb`,
        };
      }}
    >
      <Container maxWidth={false} sx={{ width: '100%', maxWidth: 480, px: { xs: '14px', sm: '20px' }, py: { xs: '14px', sm: '24px' } }}>
        <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 1.5 }}>
          <Button
            component={Link}
            to="/"
            color="inherit"
            size="small"
            startIcon={<ArrowBack />}
            sx={{ minHeight: 40, borderRadius: '10px', color: 'text.secondary', '&:hover': { color: 'text.primary' } }}
          >
            {text('返回首页', 'Back to home')}
          </Button>
          <LanguageSwitch />
        </Box>

        <Paper
          variant="outlined"
          sx={(theme) => ({
            p: { xs: '22px', sm: '34px' },
            borderRadius: '24px',
            borderColor: alpha(theme.palette.divider, 0.9),
            bgcolor: alpha(theme.palette.background.paper, theme.palette.mode === 'dark' ? 0.9 : 0.95),
            backdropFilter: 'blur(12px)',
            boxShadow: theme.palette.mode === 'dark'
              ? '0 24px 56px rgba(0, 0, 0, 0.36)'
              : '0 20px 52px rgba(20, 40, 75, 0.06)',
            backgroundImage: 'none',
            '& .MuiTypography-h5': {
              fontSize: { xs: 23, sm: 26 },
              letterSpacing: '-0.02em',
              lineHeight: 1.28,
              color: theme.palette.text.primary,
            },
            '& .MuiButton-contained, & .MuiButton-outlined': {
              borderRadius: '12px',
              minHeight: 48,
              fontWeight: 650,
              fontSize: 15,
            },
          })}
        >
          <Box
            sx={(theme) => ({
              display: 'flex',
              alignItems: 'center',
              gap: 1.25,
              mb: 2.5,
              pb: 2,
              borderBottom: `1px solid ${alpha(theme.palette.divider, 0.65)}`,
            })}
          >
            <Box
              sx={(theme) => ({
                width: 34,
                height: 34,
                borderRadius: '10px',
                display: 'grid',
                placeItems: 'center',
                color: theme.palette.mode === 'dark' ? 'primary.light' : 'primary.dark',
                bgcolor: alpha(theme.palette.primary.main, 0.12),
                border: `1px solid ${alpha(theme.palette.primary.main, 0.18)}`,
              })}
            >
              <MonitorHeartOutlined aria-hidden="true" sx={{ fontSize: 20 }} />
            </Box>
            <Box>
              <Typography component="span" variant="body2" fontWeight={700} sx={{ display: 'block', lineHeight: 1.2 }}>
                RehabAssist
              </Typography>
              <Typography component="span" variant="caption" color="text.secondary" sx={{ display: 'block', lineHeight: 1.2 }}>
                {text('康复平台', 'Rehabilitation Platform')}
              </Typography>
            </Box>
          </Box>

          <Outlet />
        </Paper>

        <Typography variant="caption" color="text.secondary" sx={{ display: 'block', textAlign: 'center', mt: 2, px: 1 }}>
          {text('受控会话 · 医疗数据按角色授权访问', 'Protected session · Role-based clinical data access')}
        </Typography>
      </Container>
    </Box>
  );
};

export default AuthPage;
