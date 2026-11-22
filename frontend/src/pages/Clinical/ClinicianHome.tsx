import React from 'react';
import { Alert, Box, Button, Card, CardActionArea, CardContent, CircularProgress, Stack, Typography } from '@mui/material';
import ArrowForwardIcon from '@mui/icons-material/ArrowForward';
import AssignmentTurnedInOutlinedIcon from '@mui/icons-material/AssignmentTurnedInOutlined';
import EventNoteOutlinedIcon from '@mui/icons-material/EventNoteOutlined';
import GroupsOutlinedIcon from '@mui/icons-material/GroupsOutlined';
import MonitorHeartOutlinedIcon from '@mui/icons-material/MonitorHeartOutlined';
import { Link } from 'react-router-dom';
import { useSelector } from 'react-redux';
import type { RootState } from '../../store';
import { useInterface } from '../../interface/InterfaceProvider';
import { usePatientOptions } from '../../hooks/usePatientOptions';
import { useFollowUpWorkbench } from '../../hooks/useFollowUpWorkbench';

const EMPTY_FILTERS = {};

export default function ClinicianHome() {
  const { text, preferences } = useInterface();
  const actor = useSelector((state: RootState) => state.auth.user);
  const isManager = actor?.role === 'health_manager';
  const basePath = isManager ? '/app/health-manager' : '/app/doctor';
  const identity = actor ? `${actor.id}:${actor.role}` : '';
  const { patients, loading: patientsLoading, error: patientsError, reload: reloadPatients } =
    usePatientOptions(actor?.role, actor?.id);
  const noPageChange = React.useCallback(() => {}, []);
  const { total: followUpTotal, statusCounts, hasStatusCounts, loading: followUpsLoading, error: followUpsError, reload: reloadFollowUps } =
    useFollowUpWorkbench(identity, '', EMPTY_FILTERS, 0, 1, noPageChange);

  const numbers = new Intl.NumberFormat(preferences.language);
  const followUpsPath = `${basePath}/follow-ups`;
  const links = [
    {
      title: text('患者管理', 'Patients'),
      description: text('查看名下患者，并进入个人档案。', 'Review your assigned patients and open their records.'),
      path: `${basePath}/patients`,
      icon: <GroupsOutlinedIcon color="primary" fontSize="large" />,
    },
    {
      title: text('随访管理', 'Follow-ups'),
      description: text('查看计划、待填写和待审阅的随访。', 'Review scheduled, awaiting completion, and awaiting review follow-ups.'),
      path: followUpsPath,
      icon: <EventNoteOutlinedIcon color="primary" fontSize="large" />,
    },
    {
      title: text('数据监测', 'Monitoring'),
      description: text('查看患者监测数据和趋势。', 'Review patient measurements and trends.'),
      path: `${basePath}/monitoring`,
      icon: <MonitorHeartOutlinedIcon color="primary" fontSize="large" />,
    },
    {
      title: text('患者记录', 'Clinical records'),
      description: text('记录并查看患者的临床资料。', 'Record and review patient clinical information.'),
      path: `${basePath}/clinical`,
      icon: <AssignmentTurnedInOutlinedIcon color="primary" fontSize="large" />,
    },
  ];

  const patientCount = patients.length === 100 ? `${numbers.format(100)}+` : numbers.format(patients.length);
  const metrics = [
    { id: 'review', label: text('待医护审阅', 'Awaiting clinical review'), value: hasStatusCounts ? numbers.format(statusCounts.in_review ?? 0) : '—',
      loading: followUpsLoading, failed: Boolean(followUpsError), path: `${followUpsPath}?status=in_review` },
    { id: 'fill', label: text('待填写随访', 'Follow-ups awaiting completion'), value: hasStatusCounts ? numbers.format(statusCounts.awaiting_fill ?? 0) : '—',
      loading: followUpsLoading, failed: Boolean(followUpsError), path: `${followUpsPath}?status=awaiting_fill` },
    { id: 'patients', label: text('名下患者', 'Assigned patients'), value: patientCount,
      loading: patientsLoading, failed: Boolean(patientsError), path: `${basePath}/patients` },
    { id: 'follow-ups', label: text('随访记录', 'Follow-up records'), value: numbers.format(followUpTotal),
      loading: followUpsLoading, failed: Boolean(followUpsError), path: followUpsPath },
  ];

  return (
    <Box sx={{ maxWidth: 1180, mx: 'auto' }}>
      <Stack spacing={{ xs: 2.5, md: 3.5 }}>
        <Box>
          <Typography variant="h4" component="h1" fontWeight={700} gutterBottom>
            {text(isManager ? '健康管理工作台' : '医生工作台', isManager ? 'Care management dashboard' : 'Doctor dashboard')}
          </Typography>
          <Typography color="text.secondary">
            {text('从这里继续处理患者管理、随访和临床记录。数据来自当前账号可访问的患者范围。', 'Continue with patient care, follow-ups, and clinical records. Data reflects the patients available to your account.')}
          </Typography>
        </Box>

        {Boolean(patientsError || followUpsError) && (
          <Stack spacing={1}>
            {Boolean(patientsError) ? <Alert severity="error" action={<Button color="inherit" size="small" onClick={reloadPatients}>{text('重试', 'Retry')}</Button>}>
              {text('患者数据加载失败。', 'Could not load patient data.')}
            </Alert> : null}
            {followUpsError ? <Alert severity="error" action={<Button color="inherit" size="small" onClick={reloadFollowUps}>{text('重试', 'Retry')}</Button>}>
              {text('随访数据加载失败。', 'Could not load follow-up data.')}
            </Alert> : null}
          </Stack>
        )}

        <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'repeat(2, minmax(0, 1fr))', md: 'repeat(4, minmax(0, 1fr))' }, gap: 2 }}>
          {metrics.map(metric => (
            <Card key={metric.id} variant="outlined" sx={{ borderColor: metric.id === 'review' ? 'primary.main' : 'divider' }}>
              <CardActionArea component={Link} to={metric.path} aria-label={metric.label} aria-describedby={`metric-${metric.id}`} sx={{ height: '100%' }}>
                <CardContent sx={{ height: '100%', display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
                  <Typography color="text.secondary" variant="body2">{metric.label}</Typography>
                  <Stack mt={1} direction="row" alignItems="center" justifyContent="space-between">
                    <Typography id={`metric-${metric.id}`} variant="h4" component="p" fontWeight={700}>
                      {metric.loading ? <CircularProgress size={22} aria-label={text('加载中', 'Loading')} /> : metric.failed ? '—' : metric.value}
                    </Typography>
                    <ArrowForwardIcon color="action" fontSize="small" />
                  </Stack>
                </CardContent>
              </CardActionArea>
            </Card>
          ))}
        </Box>

        <Box>
          <Typography variant="h5" component="h2" fontWeight={650} sx={{ mb: 1.5 }}>{text('快捷入口', 'Quick access')}</Typography>
          <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, minmax(0, 1fr))', lg: 'repeat(4, minmax(0, 1fr))' }, gap: 2 }}>
            {links.map(item => (
              <Card key={item.path} variant="outlined">
                <CardActionArea component={Link} to={item.path} aria-label={item.title} sx={{ height: '100%', alignItems: 'stretch' }}>
                  <CardContent sx={{ height: '100%', minHeight: { xs: 122, md: 165 }, display: 'flex', flexDirection: 'column', alignItems: 'flex-start' }}>
                    {item.icon}
                    <Typography variant="h6" component="h3" sx={{ mt: 1.5 }}>{item.title}</Typography>
                    <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5, flexGrow: 1 }}>{item.description}</Typography>
                    <ArrowForwardIcon color="primary" fontSize="small" sx={{ mt: 2 }} />
                  </CardContent>
                </CardActionArea>
              </Card>
            ))}
          </Box>
        </Box>
      </Stack>
    </Box>
  );
}
