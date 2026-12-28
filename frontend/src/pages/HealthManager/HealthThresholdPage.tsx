import PatientCareLinks from '../../components/common/PatientCareLinks';
import WorkspaceHeading from '../../components/common/WorkspaceHeading';
import Box from '@mui/material/Box';
import Divider from '@mui/material/Divider';
import Paper from '@mui/material/Paper';
import Link from '@mui/material/Link';
import { Link as RouterLink, useNavigate, useParams } from 'react-router-dom';
import { useSelector } from 'react-redux';
import type { RootState } from '../../store';
import PatientSelect from '../../components/common/PatientSelect';
import { useScopedPatientOption } from '../../hooks/usePatientOptions';
import MonitorHeartIcon from '@mui/icons-material/MonitorHeart';

// 导入健康阈值管理组件
import HealthThresholdManagement from '../../components/HealthManager/HealthThresholdManagement';
import { useInterface } from '../../interface/InterfaceProvider';

// 健康数据阈值管理页面
const HealthThresholdPage = () => {
  const { text } = useInterface();
  const { patientId } = useParams<{ patientId?: string }>();
  const actor = useSelector((state: RootState) => state.auth.user);
  const navigate = useNavigate();
  const scoped = useScopedPatientOption(actor?.role, actor?.id, patientId);

  return (
    <Box>
      {actor && patientId && <PatientCareLinks role={actor.role} accountId={actor.id} patientId={patientId} name={scoped.data?.name} />}
      <Link component={RouterLink} underline="hover"
        to={'/app/health-manager/monitoring' + (patientId ? '/' + encodeURIComponent(patientId) : '')}
        sx={{ display: 'inline-flex', alignItems: 'center', mb: 2, gap: 1 }}>
        <MonitorHeartIcon fontSize="small" />
        {text('返回健康监测', 'Back to monitoring')}
        {patientId && scoped.data?.name && ' · ' + scoped.data.name}
      </Link>

      <Paper variant="outlined" sx={{ p: { xs: 1.5, sm: 3 } }}>
        <WorkspaceHeading title={patientId ? text('患者专属阈值', 'Patient-specific thresholds') : text('通用阈值', 'General thresholds')} />
        {actor && <PatientSelect key={actor.id} role={actor.role} actorId={actor.id} size="small"
          label={text('选择患者', 'Select patient')}
          value={patientId ? (scoped.data ?? (scoped.loading ? undefined : { id: patientId, name: patientId })) : undefined}
          onChange={patient => navigate('/app/health-manager/thresholds' + (patient ? '/' + encodeURIComponent(patient.id) : ''))}
          sx={{ maxWidth: 370, mb: 2 }} />}
        <Divider sx={{ mb: 3 }} />

        {/* 健康数据阈值管理组件 */}
        <HealthThresholdManagement key={`${actor?.id}:${patientId || 'general'}`} patientId={patientId} patientName={scoped.data?.name} />
      </Paper>
    </Box>
  );
};

export default HealthThresholdPage;
