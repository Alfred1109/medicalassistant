import campus from '../shared/admin.svg';
import { Box, Button, Chip, Container, Paper, Stack, Typography } from '@mui/material';
import { alpha } from '@mui/material/styles';
import {
  ArrowForward,
  CalendarMonthOutlined,
  FactCheckOutlined,
  MonitorHeartOutlined,
  VerifiedUserOutlined,
} from '@mui/icons-material';
import { useSelector } from 'react-redux';
import { Link } from 'react-router-dom';
import { getRoleHomePath } from '../config/appRoutes';
import { useInterface } from '../interface/InterfaceProvider';
import LanguageSwitch from '../interface/LanguageSwitch';
import type { RootState } from '../store';

export default function HomePage() {
  const { text } = useInterface();
  const { user, token, mode, checking, identityState, loginUrl, registrationUrl } = useSelector((state: RootState) => state.auth);
  const signedIn = !checking && Boolean(user && (mode === 'oidc' || token));
  const awaitingLinkage = !checking && identityState === 'pending_binding';

  const features = [
    {
      icon: <FactCheckOutlined />,
      title: text('康复计划和待办', 'Rehabilitation plans and tasks'),
    },
    {
      icon: <CalendarMonthOutlined />,
      title: text('随访和医患沟通', 'Follow-ups and messages'),
    },
    {
      icon: <MonitorHeartOutlined />,
      title: text('健康档案和设备记录', 'Health records and device readings'),
    },
  ];

  const roles = [
    text('患者端', 'Patients'),
    text('医生工作台', 'Clinicians'),
    text('康复治疗师', 'Rehabilitation Therapists'),
  ];

  return (
    <Box
      sx={(theme) => {
        const isDark = theme.palette.mode === 'dark';
        return {
          minHeight: '100dvh',
          position: 'relative',
          overflowX: 'clip',
          background: isDark
            ? `radial-gradient(ellipse 80% 55% at 12% 0%, ${alpha(theme.palette.primary.main, 0.2)}, transparent 60%), radial-gradient(ellipse 60% 50% at 92% 18%, ${alpha(theme.palette.secondary.main, 0.14)}, transparent 55%), ${theme.palette.background.default}`
            : `radial-gradient(ellipse 80% 55% at 12% 0%, ${alpha(theme.palette.primary.main, 0.14)}, transparent 60%), radial-gradient(ellipse 55% 45% at 92% 15%, ${alpha(theme.palette.secondary.main, 0.1)}, transparent 55%), ${theme.palette.background.default}`,
          color: 'text.primary',
        };
      }}
    >
      <Box component="header" sx={{ position: 'relative', zIndex: 1 }}>
        <Container
          maxWidth="lg"
          sx={{
            minHeight: 72,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 1.5,
          }}
        >
          <Box
            component={Link}
            to="/"
            sx={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 1.25,
              color: 'text.primary',
              textDecoration: 'none',
              fontWeight: 700,
              letterSpacing: '-0.01em',
            }}
          >
            <Box
              sx={(theme) => ({
                width: 36,
                height: 36,
                borderRadius: '11px',
                display: 'grid',
                placeItems: 'center',
                color: theme.palette.mode === 'dark' ? 'primary.light' : 'primary.dark',
                bgcolor: alpha(theme.palette.primary.main, 0.12),
                border: `1px solid ${alpha(theme.palette.primary.main, 0.18)}`,
              })}
            >
              <MonitorHeartOutlined aria-hidden sx={{ fontSize: 20 }} />
            </Box>
            <Box>
              <Typography component="span" variant="subtitle2" sx={{ fontWeight: 700, display: 'block', lineHeight: 1.15 }}>
                RehabAssist
              </Typography>
              <Typography component="span" variant="caption" color="text.secondary" sx={{ display: 'block', lineHeight: 1.15 }}>
                {text('康复平台', 'Rehabilitation Platform')}
              </Typography>
            </Box>
          </Box>
          <LanguageSwitch />
        </Container>
      </Box>

      <Container component="main" maxWidth="lg" sx={{ py: { xs: 2.5, sm: 4.5, md: 6.5 }, position: 'relative', zIndex: 1 }}>
        <Box
          sx={{
            display: 'grid',
            gridTemplateColumns: { xs: '1fr', md: 'minmax(0, 1.15fr) minmax(300px, 0.85fr)' },
            gap: { xs: 2.5, md: 3 },
            alignItems: 'stretch',
          }}
        >
          <Paper
            variant="outlined"
            sx={(theme) => ({
              p: { xs: '24px', sm: '38px' },
              borderRadius: '24px',
              borderColor: alpha(theme.palette.divider, 0.9),
              bgcolor: alpha(theme.palette.background.paper, theme.palette.mode === 'dark' ? 0.88 : 0.92),
              backdropFilter: 'blur(12px)',
              boxShadow: theme.palette.mode === 'dark'
                ? '0 24px 56px rgba(0, 0, 0, 0.35)'
                : '0 20px 52px rgba(20, 40, 75, 0.06)',
              backgroundImage: 'none',
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'space-between',
              gap: 3,
            })}
          >
            <Stack spacing={2.5} alignItems="flex-start">
              <Chip
                size="small"
                icon={<VerifiedUserOutlined sx={{ fontSize: '16px !important' }} />}
                label={
                  mode === 'oidc'
                    ? text('MedVault 统一身份认证', 'MedVault Single Sign-On')
                    : text('临床康复与随访协作', 'Clinical Rehabilitation & Follow-Up')
                }
                sx={(theme) => ({
                  fontWeight: 600,
                  borderRadius: '999px',
                  bgcolor: alpha(theme.palette.primary.main, 0.1),
                  color: theme.palette.mode === 'dark' ? 'primary.light' : 'primary.dark',
                  border: `1px solid ${alpha(theme.palette.primary.main, 0.2)}`,
                  '& .MuiChip-icon': { color: 'inherit' },
                })}
              />

              <Typography
                component="h1"
                sx={{
                  fontSize: { xs: '1.95rem', sm: '2.65rem' },
                  fontWeight: 700,
                  lineHeight: 1.18,
                  letterSpacing: '-0.025em',
                  color: 'text.primary',
                  textWrap: 'balance',
                }}
              >
                {text('随访和训练，随时掌握', 'Your care plan, at a glance')}
              </Typography>


              <Box sx={{ pt: 0.5, width: { xs: '100%', sm: 'auto' } }}>
                {signedIn ? (
                  <Button
                    component={Link}
                    to={getRoleHomePath(user?.role)}
                    variant="contained"
                    size="large"
                    endIcon={<ArrowForward />}
                    sx={{
                      borderRadius: 'var(--radius-control)',
                      minHeight: 50,
                      px: 3,
                      fontWeight: 600,
                      fontSize: 15,
                      width: { xs: '100%', sm: 'auto' },
                      boxShadow: (theme) => theme.customShadows.buttonHover,
                    }}
                  >
                    {text('进入我的工作台', 'Open my workspace')}
                  </Button>
                ) : awaitingLinkage ? (
                  <Button
                    component={Link}
                    to="/auth/login"
                    variant="contained"
                    size="large"
                    endIcon={<ArrowForward />}
                    sx={{
                      borderRadius: 'var(--radius-control)',
                      minHeight: 50,
                      px: 3,
                      fontWeight: 600,
                      fontSize: 15,
                      width: { xs: '100%', sm: 'auto' },
                    }}
                  >
                    {text('查看接入状态', 'Check access status')}
                  </Button>
                ) : mode === 'legacy' || (!mode && !checking) ? (
                  <Button
                    component={Link}
                    to="/auth/login"
                    variant="contained"
                    size="large"
                    endIcon={<ArrowForward />}
                    sx={{
                      borderRadius: 'var(--radius-control)',
                      minHeight: 50,
                      px: 3,
                      fontWeight: 600,
                      fontSize: 15,
                      width: { xs: '100%', sm: 'auto' },
                    }}
                  >
                    {text('登录康复平台', 'Sign in to RehabAssist')}
                  </Button>
                ) : (
                  <Stack spacing={1.25} alignItems="flex-start" sx={{ width: { xs: '100%', sm: 'auto' } }}>
                    <Button
                      variant="contained"
                      size="large"
                      endIcon={<ArrowForward />}
                      disabled={checking || !loginUrl}
                      onClick={() => {
                        if (loginUrl) window.location.assign(loginUrl);
                      }}
                      sx={{
                        borderRadius: 'var(--radius-control)',
                        minHeight: 50,
                        px: 3,
                        fontWeight: 600,
                        fontSize: 15,
                        width: { xs: '100%', sm: 'auto' },
                        boxShadow: (theme) => theme.customShadows.buttonHover,
                      }}
                    >
                      {text('前往登录', 'Continue to sign in')}
                    </Button>
                    {registrationUrl && (
                      <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 0.5 }}>
                        <Typography variant="body2" color="text.secondary">
                          {text('还没有统一账号？', 'New to RehabAssist?')}
                        </Typography>
                        <Button href={registrationUrl} sx={{ minHeight: 40, fontWeight: 600 }}>
                          {text('创建账号', 'Create an account')}
                        </Button>
                      </Box>
                    )}
                  </Stack>
                )}
              </Box>
            </Stack>

            <Box
              sx={(theme) => ({
                pt: 2.25,
                borderTop: `1px solid ${alpha(theme.palette.divider, 0.7)}`,
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                gap: 1,
              })}
            >
              <Typography variant="caption" color="text.secondary" sx={{ mr: 0.5 }}>
                {text('适用角色', 'Built for')}:
              </Typography>
              {roles.map((role) => (
                <Chip
                  key={role}
                  label={role}
                  size="small"
                  variant="outlined"
                  sx={{ borderRadius: '8px', fontSize: '0.75rem', fontWeight: 500 }}
                />
              ))}
            </Box>
          </Paper>

          <Paper
            variant="outlined"
            sx={(theme) => ({
              p: { xs: '22px', sm: '28px' },
              minWidth: 0,
              borderRadius: '24px',
              borderColor: alpha(theme.palette.divider, 0.9),
              bgcolor: alpha(theme.palette.background.paper, theme.palette.mode === 'dark' ? 0.88 : 0.92),
              backdropFilter: 'blur(12px)',
              boxShadow: theme.palette.mode === 'dark'
                ? '0 24px 56px rgba(0, 0, 0, 0.35)'
                : '0 20px 52px rgba(20, 40, 75, 0.06)',
              backgroundImage: 'none',
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'center',
            })}
          >
            <Box component="img" src={campus} alt="" aria-hidden="true" width={400} height={168}
              sx={{ width:'100%', maxWidth:330, height:'auto', alignSelf:'center', mb:1.5 }} />
            <Stack spacing={2}>
              {features.map(({ icon, title }) => (
                <Box
                  key={title}
                  sx={(theme) => ({
                    p: 2,
                    borderRadius: '16px',
                    border: `1px solid ${alpha(theme.palette.divider, 0.75)}`,
                    bgcolor: alpha(theme.palette.background.default, theme.palette.mode === 'dark' ? 0.45 : 0.6),
                    display: 'flex',
                    gap: 1.75,
                    alignItems: "center",
                    transition: 'border-color 0.2s ease, transform 0.2s ease',
                    '&:hover': {
                      borderColor: alpha(theme.palette.primary.main, 0.35),
                      transform: 'translateY(-1px)',
                    },
                  })}
                >
                  <Box
                    sx={(theme) => ({
                      borderRadius: 'var(--radius-control)',
                      display: 'grid',
                      placeItems: 'center',
                      flex: '0 0 42px',
                      height: 42,
                      bgcolor: alpha(theme.palette.primary.main, 0.12),
                      color: theme.palette.mode === 'dark' ? 'primary.light' : 'primary.dark',
                    })}
                  >
                    {icon}
                  </Box>
                  <Box sx={{ minWidth: 0 }}>
                    <Typography component="h2" variant="subtitle1" sx={{ fontWeight: 700, color: 'text.primary', lineHeight: 1.35 }}>
                      {title}
                    </Typography>
                  </Box>
                </Box>
              ))}
            </Stack>
          </Paper>
        </Box>

      </Container>
    </Box>
  );
}
