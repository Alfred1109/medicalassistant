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
  const { user, token, mode, checking } = useSelector((state: RootState) => state.auth);
  const signedIn = !checking && Boolean(user && (mode === 'oidc' || token));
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

  return <Box sx={{ minHeight: '100dvh', bgcolor: 'background.default' }}>
    <Box component="header" sx={{ borderBottom: 1, borderColor: 'divider', bgcolor: 'background.paper' }}>
      <Container maxWidth="lg" sx={{ minHeight: 66, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1 }}>
        <Box component={Link} to="/" sx={{ display: 'inline-flex', alignItems: 'center', gap: 1, color: 'text.primary', fontWeight: 750 }}>
          <MonitorHeartOutlined sx={{ color: 'primary.main' }} aria-hidden />
          RehabAssist
        </Box>
        <LanguageSwitch />
      </Container>
    </Box>

    <Container component="main" maxWidth="lg" sx={{ py: { xs: 3, sm: 5, md: 7 } }}>
      <Box sx={{
        display: 'grid', gridTemplateColumns: { xs: '1fr', md: 'minmax(0, 1.15fr) minmax(0, 1fr)' },
        gap: { xs: 3, md: 7 }, alignItems: 'center',
        py: { xs: 3, sm: 5, md: 7 }, px: { xs: 2, sm: 4, md: 6 }, borderRadius: 4,
        color: '#f5fbff', background: 'linear-gradient(125deg, #122541 0%, #163752 57%, #13594f 100%)',
      }}>
        <Stack spacing={2.5} alignItems="flex-start">
          <Typography component="h1" sx={{ fontSize: { xs: '2.05rem', sm: '2.65rem', lg: '3rem' }, fontWeight: 750, lineHeight: 1.12, maxWidth: '100%', textWrap: 'balance' }}>
            {text('随访和训练，随时掌握', 'Your care plan, at a glance')}
          </Typography>
          <Typography sx={{ color: '#d5e7f3', maxWidth: '47ch', fontSize: { xs: '1rem', sm: '1.05rem' } }}>
            {text('患者、医生和健康管理师在同一个平台查看康复安排、记录训练进展并跟进随访。', 'Patients, doctors, and care managers use RehabAssist to review care plans, record training, and follow up.')}
          </Typography>
          <Button component={Link} to={signedIn ? getRoleHomePath(user?.role) : '/auth/login'}
            variant="contained" size="large" endIcon={<ArrowForward />}
            sx={{ bgcolor: '#ecfdf5', color: '#10372f', '&:hover': { bgcolor: '#bdf1dd' } }}>
            {signedIn ? text('进入我的工作台', 'Open my workspace') : text('登录康复平台', 'Sign in to RehabAssist')}
          </Button>
        </Stack>

        <Paper elevation={0} sx={{
          p: { xs: 2, sm: 3 }, minWidth: 0, borderRadius: 3, color: 'inherit',
          bgcolor: alpha('#e1f4ff', 0.08), border: `1px solid ${alpha('#e1f4ff', 0.3)}`,
          backgroundImage: 'none',
        }}>
          <Stack spacing={2.25}>
            {features.map(({ icon, title, detail }) => <Stack key={title} direction="row" spacing={1.5} alignItems="flex-start">
              <Box sx={{ borderRadius: 1.5, display: 'grid', placeItems: 'center', flex: '0 0 40px', height: 40, bgcolor: 'rgba(167, 243, 208, 0.14)', color: '#b1f0d5' }}>{icon}</Box>
              <Box sx={{ minWidth: 0 }}>
                <Typography component="h2" variant="subtitle1" sx={{ fontWeight: 700 }}>{title}</Typography>
                <Typography variant="body2" sx={{ color: '#d5e7f3', mt: 0.25 }}>{detail}</Typography>
              </Box>
            </Stack>)}
          </Stack>
        </Paper>
      </Box>

      <Box sx={{ pt: 3, px: { xs: 0, sm: 1 } }}>
        <Typography variant="body2" color="text.secondary">
          {text('登录后按账号角色进入对应工作台，患者只可访问本人获授权的资料。', 'Sign in to open the workspace for your role. Patients can access their own authorized records.')}
        </Typography>
      </Box>
    </Container>
  </Box>;
}
