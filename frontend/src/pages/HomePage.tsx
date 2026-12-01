import { Box, Button, Container, Paper, Stack, Typography } from '@mui/material';
import { alpha } from '@mui/material/styles';
import { ArrowForward, CalendarMonthOutlined, FactCheckOutlined, MonitorHeartOutlined } from '@mui/icons-material';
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
      detail: text('查看医护发布的方案，填写问卷并提交训练反馈。', 'Follow plans published by your care team, complete questionnaires, and report your training.'),
    },
    {
      icon: <CalendarMonthOutlined />,
      title: text('随访和医患沟通', 'Follow-ups and messages'),
      detail: text('查看随访安排，联系已建立诊疗关系的医护人员。', 'See your follow-up schedule and message your care team.'),
    },
    {
      icon: <MonitorHeartOutlined />,
      title: text('健康档案和设备记录', 'Health records and device readings'),
      detail: text('查看已记录的健康资料和已上传的设备读数。', 'Review recorded health information and uploaded device readings.'),
    },
  ];

  return <Box sx={(theme) => ({
    minHeight: '100dvh',
    background: `radial-gradient(ellipse at 15% 0%, ${alpha(theme.palette.primary.main, 0.16)}, transparent 55%), #f3f6fb`,
    color: '#172033',
  })}>
    <Box component="header">
      <Container maxWidth="lg" sx={{ minHeight: 66, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1 }}>
        <Box component={Link} to="/" sx={{ display: 'inline-flex', alignItems: 'center', gap: 1.25, color: '#172033', fontWeight: 700 }}>
          <Box sx={(theme) => ({
            width: 32, height: 32, borderRadius: '10px', display: 'grid', placeItems: 'center',
            color: 'primary.dark', bgcolor: alpha(theme.palette.primary.main, 0.12),
          })}>
            <MonitorHeartOutlined aria-hidden sx={{ fontSize: 20 }} />
          </Box>
          RehabAssist · {text('康复平台', 'Rehabilitation Platform')}
        </Box>
        <LanguageSwitch />
      </Container>
    </Box>

    <Container component="main" maxWidth="lg" sx={{ py: { xs: 3, sm: 5, md: 7 } }}>
      <Box sx={{
        display: 'grid', gridTemplateColumns: { xs: '1fr', md: 'minmax(0, 1.15fr) minmax(280px, 0.9fr)' },
        gap: { xs: 2, md: 3 }, alignItems: 'stretch',
      }}>
        <Paper variant="outlined" sx={{
          p: { xs: '22px', sm: '34px' }, borderRadius: '20px', borderColor: '#dce3ef',
          boxShadow: '0 16px 48px rgba(27, 49, 80, 0.05)', backgroundImage: 'none',
        }}>
          <Stack spacing={2.5} alignItems="flex-start">
            <Typography component="h1" sx={{ fontSize: { xs: '2.05rem', sm: '2.65rem' }, fontWeight: 700, lineHeight: 1.2, letterSpacing: '-0.4px', color: '#172033', textWrap: 'balance' }}>
              {text('随访和训练，随时掌握', 'Your care plan, at a glance')}
            </Typography>
            <Typography sx={{ color: '#53627a', maxWidth: '47ch', fontSize: '1rem', lineHeight: 1.65 }}>
              {text('患者、医生和健康管理师在同一个平台查看康复安排、记录训练进展并跟进随访。', 'Patients, doctors, and care managers use RehabAssist to review care plans, record training, and follow up.')}
            </Typography>
            {signedIn ? <Button component={Link} to={getRoleHomePath(user?.role)}
              variant="contained" size="large" endIcon={<ArrowForward />}
              sx={{ borderRadius: '10px', minHeight: 48, px: 2.5, fontWeight: 650, fontSize: 15 }}>
              {text('进入我的工作台', 'Open my workspace')}
            </Button> : awaitingLinkage ? <Button component={Link} to="/auth/login"
              variant="contained" size="large" endIcon={<ArrowForward />}
              sx={{ borderRadius: '10px', minHeight: 48, px: 2.5, fontWeight: 650, fontSize: 15 }}>
              {text('查看接入状态', 'Check access status')}
            </Button> : mode === 'legacy' || (!mode && !checking) ? <Button component={Link} to="/auth/login"
              variant="contained" size="large" endIcon={<ArrowForward />}
              sx={{ borderRadius: '10px', minHeight: 48, px: 2.5, fontWeight: 650, fontSize: 15 }}>
              {text('登录康复平台', 'Sign in to RehabAssist')}
            </Button> : <Stack spacing={1} alignItems="flex-start">
              <Button variant="contained" size="large" endIcon={<ArrowForward />} disabled={checking || !loginUrl}
                onClick={() => { if (loginUrl) window.location.assign(loginUrl); }}
                sx={{ borderRadius: '10px', minHeight: 48, px: 2.5, fontWeight: 650, fontSize: 15 }}>
                {text('前往登录', 'Continue to sign in')}
              </Button>
              {registrationUrl && <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap' }}>
                <Typography variant="body2" sx={{ color: '#53627a' }}>{text('还没有统一账号？', 'New to RehabAssist?')}</Typography>
                <Button href={registrationUrl} sx={{ minHeight: 40 }}>{text('创建账号', 'Create an account')}</Button>
              </Box>}
            </Stack>}
          </Stack>
        </Paper>

        <Paper variant="outlined" sx={{
          p: { xs: '22px', sm: '28px' }, minWidth: 0, borderRadius: '20px', borderColor: '#dce3ef',
          boxShadow: '0 16px 48px rgba(27, 49, 80, 0.05)', backgroundImage: 'none',
        }}>
          <Stack spacing={2.25}>
            {features.map(({ icon, title, detail }) => <Stack key={title} direction="row" spacing={1.5} alignItems="flex-start">
              <Box sx={(theme) => ({
                borderRadius: '10px', display: 'grid', placeItems: 'center', flex: '0 0 40px', height: 40,
                bgcolor: alpha(theme.palette.primary.main, 0.12), color: 'primary.dark',
              })}>{icon}</Box>
              <Box sx={{ minWidth: 0 }}>
                <Typography component="h2" variant="subtitle1" sx={{ fontWeight: 700, color: '#172033' }}>{title}</Typography>
                <Typography variant="body2" sx={{ color: '#53627a', mt: 0.25, lineHeight: 1.65 }}>{detail}</Typography>
              </Box>
            </Stack>)}
          </Stack>
        </Paper>
      </Box>

      <Box sx={{ pt: 3, px: { xs: 0, sm: 1 } }}>
        <Typography variant="body2" sx={{ color: '#53627a' }}>
          {text('登录后按账号角色进入对应工作台，患者只可访问本人获授权的资料。', 'Sign in to open the workspace for your role. Patients can access their own authorized records.')}
        </Typography>
      </Box>
    </Container>
  </Box>;
}
