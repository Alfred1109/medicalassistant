import { Link } from 'react-router-dom';
import { patientFile } from './patientFile';
import WorkspaceHeading from '../../components/common/WorkspaceHeading';
import React from 'react';
import {
  Alert, Button,
  Box,
  Chip,
  CircularProgress,
  Paper,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Typography,
} from '@mui/material';
import MonitorHeartIcon from '@mui/icons-material/MonitorHeart';
import { useSelector } from 'react-redux';
import type { RootState } from '../../store';
import { patientClinical } from '../../services/patientClinical';
import type { PatientHealthAlert, PatientIndicatorRow } from '../../services/patientClinical';
import { useInterface } from '../../interface/InterfaceProvider';

// 指标对照状态与后端 evaluate_indicators 的 state 取值一一对应；未知取值如实回显。
export function indicatorStateLabel(state: string, text: (zh: string, en: string) => string = zh => zh): string {
  const labels: Record<string, string> = {
    inside: text('达标', 'Within range'),
    outside: text('超出范围', 'Out of range'),
    missing: text('暂无数据', 'No data'),
    unbounded: text('未设上下限', 'No limits set'),
    unit_mismatch: text('报告与参考单位不符', 'Units do not match'),
    invalid_bounds: text('参考范围待核实', 'Reference range needs review'),
    not_numeric: text('数值无法对照', 'Cannot compare value'),
  };
  return labels[state] ?? state;
}

export function alertLevelLabel(level: string | undefined, text: (zh: string, en: string) => string = zh => zh): string {
  return level === 'critical' ? text('危急', 'Critical') : level === 'warning' ? text('警告', 'Warning') : (level || text('警告', 'Warning'));
}

export function alertStatusLabel(status: string | undefined, text: (zh: string, en: string) => string = zh => zh): string {
  const labels: Record<string, string> = {
    active: text('待处理', 'Active'),
    resolved: text('已解决', 'Resolved'),
    ignored: text('已忽略', 'Ignored'),
  };
  return labels[status ?? ''] ?? (status || text('待处理', 'Active'));
}

// 上下限展示不做任何换算，与医护录入的字典值一致。
export function boundsText(low: number | null, high: number | null, unit: string, text: (zh: string, en: string) => string = zh => zh): string {
  const suffix = unit ? ` ${unit}` : '';
  if (low !== null && low !== undefined && high !== null && high !== undefined) return `${low} ~ ${high}${suffix}`;
  if (low !== null && low !== undefined) return `≥ ${low}${suffix}`;
  if (high !== null && high !== undefined) return `≤ ${high}${suffix}`;
  return text('未设上下限', 'No limits set');
}

const HealthStatus: React.FC = () => {
  const { text } = useInterface();
  const user = useSelector((state: RootState) => state.auth.user);
  const [indicators, setIndicators] = React.useState<PatientIndicatorRow[]>([]);
  const [indicatorMeta, setIndicatorMeta] = React.useState<{ configured: boolean; message: string; coverage: { inside: number; compared: number } | null }>(
    { configured: false, message: '', coverage: null });
  const [alerts, setAlerts] = React.useState<PatientHealthAlert[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);

  const load = React.useCallback(async (signal?: AbortSignal) => {
    if (!user?.id) return;
    setLoading(true);
    setError(null);
    try {
      const patientId = await patientClinical.selfId(signal);
      const [indicatorResponse, alertResponse] = await Promise.all([
        patientClinical.indicators(patientId, signal),
        patientClinical.alerts(patientId, 0, 100, signal),
      ]);
      if (signal?.aborted) return;
      const indicatorData = indicatorResponse.data;
      setIndicators(Array.isArray(indicatorData?.indicators) ? indicatorData.indicators : []);
      setIndicatorMeta({
        configured: Boolean(indicatorData?.configured),
        message: indicatorData?.message || '',
        coverage: indicatorData?.within_bounds ? {
          inside: indicatorData.within_bounds.inside,
          compared: indicatorData.within_bounds.compared,
        } : null,
      });
      setAlerts(Array.isArray(alertResponse.data?.alerts) ? alertResponse.data.alerts : []);
    } catch (err: any) {
      if (!signal?.aborted) {
        setError(err?.response?.data?.detail?.message || err?.response?.data?.detail || err?.message || '健康数据加载失败');
        setIndicators([]);
        setAlerts([]);
      }
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [user?.id]);

  React.useEffect(() => {
    const controller = new AbortController();
    load(controller.signal);
    return () => controller.abort();
  }, [load]);

  return (
    <Paper sx={{ p: { xs: 2, md: 3 } }}>
      <Stack spacing={3}>
        <WorkspaceHeading icon={<MonitorHeartIcon color="primary" />} title={<Box component="span" sx={{ wordBreak: 'keep-all' }}>
          {text('健康指标', 'Health indicators')}<wbr />{text('与预警', ' and alerts')}
        </Box>} mb={0} />
        {loading && <Box role="status"><CircularProgress size={24} aria-label={text('正在加载健康数据', 'Loading health data')} /></Box>}
        {error && <Alert severity="error">{error}</Alert>}

        <Stack spacing={1}>
          <Typography variant="h6" component="h2">{text('指标达标对照', 'Indicator range check')}</Typography>
          <Button component={Link} sx={{alignSelf:'flex-start',minHeight:44}} to={patientFile('indicators')}>{text('查看对照详情与下载','Comparison details and download')}</Button>
          {indicatorMeta.message && <Typography variant="body2" color="text.secondary">
            {indicatorMeta.configured ? indicatorMeta.message : text('未配置指标，不计算达标率或 ICF 评分', 'No indicators configured. No target rate or ICF score.')}
          </Typography>}
          {indicatorMeta.coverage && <Typography variant="body2" color="text.secondary">{text(`最近一次对照：${indicatorMeta.coverage.inside}/${indicatorMeta.coverage.compared} 项达标`, `Most recent comparison: ${indicatorMeta.coverage.inside} of ${indicatorMeta.coverage.compared} within range`)}</Typography>}
          {!loading && !error && (indicatorMeta.configured || !indicatorMeta.message) && indicators.length === 0 && (
            <Alert severity="info">{text('还没有可对照的指标数据。', 'There are no indicator values to compare yet.')}</Alert>
          )}
          {indicators.length > 0 && (
            <TableContainer>
              <Table size="small">
                <TableHead>
                  <TableRow>
                    <TableCell>{text('指标', 'Indicator')}</TableCell>
                    <TableCell>{text('本次结果', 'Current result')}</TableCell>
                    <TableCell>{text('参考范围', 'Reference range')}</TableCell>
                    <TableCell>{text('对照状态', 'Range status')}</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {indicators.map(row => (
                    <TableRow key={row.id}>
                      <TableCell>{row.label}</TableCell>
                      <TableCell>{row.value ?? '—'}{row.source_unit ? ` ${row.source_unit}` : ''}{row.report_date && <Typography variant="caption" display="block">{row.report_date}</Typography>}</TableCell>
                      <TableCell>{boundsText(row.low, row.high, row.unit, text)}</TableCell>
                      <TableCell>
                        <Chip size="small" color={row.state === 'inside' ? 'success' : row.state === 'outside' ? 'error' : 'default'}
                              label={indicatorStateLabel(row.state, text)} />
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableContainer>
          )}
        </Stack>

        <Stack spacing={1}>
          <Typography variant="h6" component="h2">{text('健康预警（只读）', 'Health alerts (read only)')}</Typography>
          {!loading && !error && alerts.length === 0 && (
            <Alert severity="info">{text('当前没有健康预警记录。', 'There are no health alerts.')}</Alert>
          )}
          {alerts.map(alert => (
            <Alert
              key={alert.id}
              severity={alert.alert_level === 'critical' ? 'error' : 'warning'}
              sx={{ '& .MuiAlert-message': { width: '100%' } }}
            >
              <Stack spacing={0.5}>
                <Stack direction="row" spacing={1} alignItems="center" sx={{ flexWrap: 'wrap' }}>
                  <Chip size="small" color={alert.alert_level === 'critical' ? 'error' : 'warning'}
                        label={alertLevelLabel(alert.alert_level, text)} />
                  <Chip size="small" variant="outlined" label={alertStatusLabel(alert.status, text)} />
                  <Typography variant="body2">{alert.test_name || alert.vital_type || alert.data_type || text('健康数据', 'Health data')}</Typography>
                </Stack>
                <Typography variant="body2">
                  {text('记录值：', 'Recorded value: ')}{typeof alert.value === 'object' ? JSON.stringify(alert.value) : String(alert.value ?? '—')}
                  {alert.unit ? ` ${alert.unit}` : ''}
                </Typography>
                {alert.resolved_at && (
                  <Typography variant="body2" color="text.secondary">
                    {text('处理备注：', 'Resolution notes: ')}{alert.resolution_notes || text('（无备注）', '(No notes)')}
                  </Typography>
                )}
              </Stack>
            </Alert>
          ))}
        </Stack>
      </Stack>
    </Paper>
  );
};

export default HealthStatus;
