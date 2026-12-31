import { Box, Button, Stack } from '@mui/material';
import { Link, useLocation } from 'react-router-dom';
import { useSelector } from 'react-redux';
import { useInterface } from '../../interface/InterfaceProvider';
import type { RootState } from '../../store';

const steps = [
  { path: '/app/admin/project-sync', zh: '项目同步配置', en: 'Project sync settings' },
  { path: '/app/admin/patient-links', zh: '患者与问卷来源', en: 'Patient & questionnaire sources' },
  { path: '/app/admin/form-fill', zh: '问卷填报任务', en: 'Fill tasks' },
  { path: '/app/admin/integration-runs', zh: '同步记录', en: 'Sync history' },
];

export default function AdminQuestionnaireFlow({ compact = false }: { compact?: boolean } = {}) {
  const { pathname } = useLocation();
  const { text } = useInterface();
  const role = useSelector((state: RootState) => state.auth.user?.role);
  if (role !== 'admin') return null;

  return <Box component="nav" aria-label={text('问卷接入流程', 'Questionnaire integration flow')} sx={{ mb: compact ? 0.5 : 2 }}>
    <Stack direction="row" spacing={1} useFlexGap flexWrap="wrap">
      {steps.filter(step => !compact || !pathname.startsWith(step.path)).map(step => <Button key={step.path} component={Link} to={step.path}
        variant={pathname.startsWith(step.path) ? 'contained' : 'outlined'} size="small"
        aria-current={pathname.startsWith(step.path) ? 'page' : undefined}>
        {text(step.zh, step.en)}
      </Button>)}
    </Stack>
  </Box>;
}
