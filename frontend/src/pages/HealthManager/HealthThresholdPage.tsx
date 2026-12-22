import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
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
      <Link component={RouterLink} underline="hover"
        to={'/app/health-manager/monitoring' + (patientId ? '/' + encodeURIComponent(patientId) : '')}
        sx={{ display: 'inline-flex', alignItems: 'center', mb: 2, gap: 1 }}>
        <MonitorHeartIcon fontSize="small" />
        {text('返回健康监测', 'Back to monitoring')}
        {patientId && scoped.data?.name && ' · ' + scoped.data.name}
      </Link>

      <Paper variant="outlined" sx={{ p: { xs: 1.5, sm: 3 } }}>
        <Typography component="h1" variant="h5" gutterBottom>
          {text('健康数据阈值管理', 'Health thresholds')}
          {patientId && ` - ${text('患者专属阈值', 'Patient-specific')}`}
        </Typography>
        <Typography variant="body2" color="text.secondary" paragraph>
          {text('在此页面，您可以管理健康数据的正常、警告和危险阈值范围。', 'Manage normal, warning, and danger thresholds for health data here.')}
          {patientId
            ? text('当前设置将仅应用于指定患者，优先级高于通用阈值。', 'These settings apply only to this patient and take priority over general thresholds.')
            : text('当前设置为通用阈值，适用于所有未设置专属阈值的患者。', 'These general settings apply to patients without individual thresholds.')}
        </Typography>
        {actor && <PatientSelect key={actor.id} role={actor.role} actorId={actor.id} size="small"
          label={text('患者专属阈值', 'Patient-specific thresholds')}
          value={patientId ? (scoped.data ?? (scoped.loading ? undefined : { id: patientId, name: patientId })) : undefined}
          onChange={patient => navigate('/app/health-manager/thresholds' + (patient ? '/' + encodeURIComponent(patient.id) : ''))}
          sx={{ maxWidth: 370, mb: 2 }} />}
        <Divider sx={{ mb: 3 }} />

        {/* 健康数据阈值管理组件 */}
        <HealthThresholdManagement key={`${actor?.id}:${patientId || 'general'}`} patientId={patientId} />
      </Paper>
    </Box>
  );
};

export default HealthThresholdPage;
