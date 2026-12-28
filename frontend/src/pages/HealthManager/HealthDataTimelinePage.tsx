import PatientCareLinks from '../../components/common/PatientCareLinks';
import WorkspaceHeading from '../../components/common/WorkspaceHeading';
import PatientDirectoryStart from '../../components/common/PatientDirectoryStart';
import { healthDataQualityFlags, healthDataType } from '../../utils/healthDataFacts';
import { convertHealthDataToTimelineItems, dataTypeLabelMap, getDisplayValue, type HealthDataTimelineItem } from '../../utils/healthDataTimeline';
import { formatAppDate } from '../../utils/dateTime';
import { useState, useEffect } from 'react';
import {
  Box,
  Typography,
  Paper,
  Button,
  Snackbar,
  Alert,
  Stack,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
} from '@mui/material';
import Badge from '@mui/material/Badge';
import RefreshIcon from '@mui/icons-material/Refresh';
import WarningIcon from '@mui/icons-material/Warning';
import { useParams, useNavigate, useSearchParams } from 'react-router-dom';
import { useSelector } from 'react-redux';
import type { RootState } from '../../store';
import PatientSelect from '../../components/common/PatientSelect';
import { useScopedPatientOption } from '../../hooks/usePatientOptions';

// 导入组件
import HealthDataTimeline from '../../components/HealthManager/HealthDataTimeline';
import { apiService } from '../../services/api';
import api from '../../services/api';
import * as XLSX from 'xlsx';
import { useInterface } from '../../interface/InterfaceProvider';

// 健康数据类型（对应后端 HealthDataResponse：data_content 承载具体数值）
interface HealthData {
  id: string;
  patient_id: string;
  data_type: string;
  data_content: {
    value?: string | number | { systolic?: number; diastolic?: number; [key: string]: any };
    unit?: string;
    notes?: string;
    type?: string;
    [key: string]: any;
  };
  source?: string;
  recorded_by?: string;
  recorded_at: string;
  created_at: string;
  updated_at: string;
  metadata?: { [key: string]: any };
  alert_level?: string;
  alert_status?: string;
  alert_message?: string;
  [key: string]: any;
}

// 预警数据类型（对应后端 AlertResponse，GET /health/alerts/alerts）
interface AlertData {
  id: string;
  health_data_id: string;
  patient_id: string;
  data_type: string;
  vital_type?: string;
  value: number | { [key: string]: any };
  unit?: string;
  alert_level: string;
  status: string;
  recorded_at?: string;
  resolved_at?: string;
  resolved_by?: string;
  resolution_notes?: string;
}


function timelinePdfPages(rows: HealthDataTimelineItem[]) {
  const chunks = rows.length ? Array.from({ length: Math.ceil(rows.length / 26) }, (_, index) => rows.slice(index * 26, index * 26 + 26)) : [[]];
  return Promise.all(chunks.map(chunk => new Promise<{ jpeg: Uint8Array; width: number; height: number }>(resolve => {
    const canvas = document.createElement('canvas');
    canvas.width = 1240;
    canvas.height = 1754;
    const ctx = canvas.getContext('2d');
    if (!ctx) { resolve({ jpeg: new Uint8Array(), width: canvas.width, height: canvas.height }); return; }
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#111111';
    ctx.font = '36px sans-serif';
    ctx.fillText('健康数据时间线', 64, 90);
    ctx.font = '24px sans-serif';
    (chunk.length ? chunk : [{ timestamp: '', data_type: '', title: '当前没有可导出的记录', value: '', unit: '' } as HealthDataTimelineItem]).forEach((item, index) => {
      ctx.fillText(`${item.timestamp}  ${item.data_type}  ${item.title}  ${item.value} ${item.unit}`.slice(0, 72), 64, 170 + index * 58);
      if (item.metadata?.quality_flags?.length) {
        ctx.font = '16px sans-serif';
        ctx.fillText(`质量标记：${item.metadata.quality_flags.join('、')}`.slice(0, 100), 64, 194 + index * 58);
        ctx.font = '24px sans-serif';
      }
    });
    canvas.toBlob(blob => {
      if (!blob) { resolve({ jpeg: new Uint8Array(), width: canvas.width, height: canvas.height }); return; }
      blob.arrayBuffer().then(buffer => resolve({ jpeg: new Uint8Array(buffer), width: canvas.width, height: canvas.height }));
    }, 'image/jpeg', 0.85);
  })));
}

function jpegPagesToPdf(pages: Array<{ jpeg: Uint8Array; width: number; height: number }>) {
  const encoder = new TextEncoder();
  const parts: Uint8Array[] = [];
  const offsets: number[] = [];
  let length = 0;
  const push = (value: string | Uint8Array) => {
    const bytes = typeof value === 'string' ? encoder.encode(value) : value;
    parts.push(bytes);
    length += bytes.length;
  };
  push('%PDF-1.4\n');
  const kids: string[] = [];
  pages.forEach((page, index) => {
    const pageId = 3 + index * 3;
    const content = 'q\n595 0 0 842 0 0 cm\n/Im0 Do\nQ\n';
    kids.push(`${pageId} 0 R`);
    offsets[pageId] = length;
    push(`${pageId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents ${pageId + 1} 0 R /Resources << /XObject << /Im0 ${pageId + 2} 0 R >> >> >>\nendobj\n`);
    offsets[pageId + 1] = length;
    push(`${pageId + 1} 0 obj\n<< /Length ${encoder.encode(content).length} >>\nstream\n${content}endstream\nendobj\n`);
    offsets[pageId + 2] = length;
    push(`${pageId + 2} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${page.width} /Height ${page.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${page.jpeg.length} >>\nstream\n`);
    push(page.jpeg);
    push('\nendstream\nendobj\n');
  });
  offsets[1] = length;
  push('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
  offsets[2] = length;
  push(`2 0 obj\n<< /Type /Pages /Count ${pages.length} /Kids [${kids.join(' ')}] >>\nendobj\n`);
  const xref = length;
  const count = 3 + pages.length * 3;
  let xrefText = `xref\n0 ${count}\n0000000000 65535 f \n`;
  for (let id = 1; id < count; id += 1) xrefText += `${String(offsets[id] || 0).padStart(10, '0')} 00000 n \n`;
  push(xrefText);
  push(`trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`);
  const out = new Uint8Array(length);
  let cursor = 0;
  parts.forEach(part => { out.set(part, cursor); cursor += part.length; });
  return out;
}

// 健康数据时间线页面组件
function HealthDataTimelinePage() {
  const actor = useSelector((state: RootState) => state.auth.user);
  const { patientId: routePatientId } = useParams<{ patientId?: string }>();
  const [searchParams] = useSearchParams();
  const patientId = routePatientId || searchParams.get('patientId') || '';
  return <TimelineForPatient key={`${actor?.id}:${patientId}`} patientId={patientId} actorId={actor?.id || ''} />;
}

function TimelineForPatient({ patientId, actorId }: { patientId: string; actorId: string }) {
  const { text } = useInterface();
  // 状态
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [healthData, setHealthData] = useState<HealthData[]>([]);
  const [alerts, setAlerts] = useState<AlertData[]>([]);
  const [alertsUnavailable, setAlertsUnavailable] = useState(false);
  const [showAlertsOnly, setShowAlertsOnly] = useState<boolean>(false);
  const [detailItem, setDetailItem] = useState<HealthData | null>(null);
  const [snackbar, setSnackbar] = useState({
    open: false,
    message: '',
    severity: 'info' as 'info' | 'warning' | 'error'
  });

  const navigate = useNavigate();
  const scoped = useScopedPatientOption('health_manager', actorId, patientId);
  const openPatient = (id: string) => navigate('/app/health-manager/health-data-timeline' + (id ? '/' + encodeURIComponent(id) : ''));
  const patientSelect = <PatientSelect size="small" role="health_manager" actorId={actorId} label={text('选择患者', 'Select a patient')}
    value={patientId ? scoped.data ?? { id: patientId, name: patientId } : undefined}
    onChange={patient => openPatient(patient?.id ?? '')}
    sx={{ maxWidth: 370, mb: 2 }} />;

  // 加载健康数据与预警数据（均为真实接口）
  const loadHealthData = async () => {
    if (!patientId) return;
    try {
      setLoading(true);

      // 获取健康数据：GET /health-records/health-data?patient_id=...
      const response = await apiService.getHealthData(patientId);
      const fetchedData: HealthData[] = response.data;

      // 获取预警数据：GET /health/alerts/alerts?patient_id=...
      // 即使预警接口失败，仍然显示基本健康数据
      let fetchedAlerts: AlertData[] = [];
      try {
        const alertsResponse = await api.get('/health/alerts/alerts', {
          params: { patient_id: patientId }
        });
        if (!Array.isArray(alertsResponse.data)) throw new Error('Invalid alert response');
        fetchedAlerts = alertsResponse.data;
        setAlertsUnavailable(false);
      } catch (alertErr) {
        console.error('获取健康预警数据失败:', alertErr);
        setAlertsUnavailable(true);
        setShowAlertsOnly(false);
      }

      setAlerts(fetchedAlerts);

      // 将预警信息按 health_data_id 关联到健康数据
      // （AlertResponse 无 message 字段，预警详情以级别/状态为准，
      // 已处理的预警以 resolution_notes 作为说明）
      const dataWithAlerts = fetchedData.map(item => {
        const relatedAlert = fetchedAlerts.find(alert => alert.health_data_id === item.id);
        if (relatedAlert) {
          return {
            ...item,
            alert_level: relatedAlert.alert_level,
            alert_status: relatedAlert.status,
            alert_message: relatedAlert.status !== 'active' && relatedAlert.resolution_notes
              ? relatedAlert.resolution_notes
              : undefined
          };
        }
        return item;
      });

      setHealthData(dataWithAlerts);
      setError(null);
    } catch (err: any) {
      console.error('加载健康数据失败:', err);
      setError(err.response?.data?.detail || '加载健康数据失败，请稍后重试');
    } finally {
      setLoading(false);
    }
  };

  // 初始化加载数据
  useEffect(() => {
    loadHealthData();
  }, [patientId]);

  // 全量时间线项目
  const allTimelineItems = convertHealthDataToTimelineItems(healthData);

  // "仅显示异常数据" 时前端过滤出带预警的项目
  const timelineData = showAlertsOnly
    ? allTimelineItems.filter(item =>
        item.metadata && (item.metadata.alert_level === 'warning' || item.metadata.alert_level === 'critical')
      )
    : allTimelineItems;

  // 处理时间线项目点击事件：打开该项目真实数据的详情对话框
  const handleTimelineItemClick = (item: HealthDataTimelineItem) => {
    const originalData = healthData.find(data => data.id === item.id);
    if (originalData) {
      setDetailItem(originalData);
    }
  };

  const tableRows = () => timelineData.map(item => ({
    时间: item.timestamp, 类型: item.data_type, 标题: item.title, 数值: item.value, 单位: item.unit,
    质量标记: (item.metadata?.quality_flags || []).join('、'),
  }));

  const saveBlob = (blob: Blob, name: string) => {
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = name;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  const csvBlob = () => {
    const header = ['时间', '类型', '标题', '数值', '单位', '质量标记'];
    const lines = timelineData.map(item => [item.timestamp, item.data_type, item.title, item.value, item.unit, (item.metadata?.quality_flags || []).join('、')]
      .map(value => `"${String(value ?? '').replace(/"/g, '""')}"`).join(','));
    return new Blob([`\uFEFF${[header.join(','), ...lines].join('\n')}`], { type: 'text/csv;charset=utf-8' });
  };

  const downloadExcel = () => {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(tableRows()), '时间线');
    const bytes = XLSX.write(book, { bookType: 'xlsx', type: 'array' });
    saveBlob(new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), 'health-timeline.xlsx');
    setSnackbar({ open: true, message: `已下载 ${timelineData.length} 条记录的 Excel 文件。`, severity: 'info' });
  };

  const downloadPdf = async () => {
    const pages = await timelinePdfPages(timelineData);
    saveBlob(new Blob([jpegPagesToPdf(pages)], { type: 'application/pdf' }), 'health-timeline.pdf');
    setSnackbar({ open: true, message: `已下载 ${timelineData.length} 条记录的 PDF。`, severity: 'info' });
  };

  const handleExport = (_data: HealthDataTimelineItem[], format: 'csv' | 'pdf' | 'excel') => {
    if (format === 'excel') { downloadExcel(); return; }
    if (format === 'pdf') { void downloadPdf(); return; }
    saveBlob(csvBlob(), 'health-timeline.csv');
    setSnackbar({ open: true, message: `已下载 ${timelineData.length} 条记录的 CSV。`, severity: 'info' });
  };

  const handleShare = async () => {
    const file = new File([csvBlob()], 'health-timeline.csv', { type: 'text/csv' });
    if (navigator.share && navigator.canShare?.({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: '健康数据时间线' });
        setSnackbar({ open: true, message: '已交给系统分享当前能看到的记录。', severity: 'info' });
        return;
      } catch {
        return;
      }
    }
    saveBlob(csvBlob(), 'health-timeline.csv');
    setSnackbar({ open: true, message: '当前浏览器不能直接分享文件，已改为下载 CSV。没有生成公开链接。', severity: 'info' });
  };

  // 切换仅显示预警数据
  const toggleAlertsOnly = () => {
    setShowAlertsOnly(!showAlertsOnly);
  };

  // 关闭提示消息
  const handleCloseSnackbar = () => {
    setSnackbar({ ...snackbar, open: false });
  };

  // 由健管师从授权目录选择患者后读取时间线。
  if (!patientId) {
    return (
      <Box>
        <WorkspaceHeading title={text('健康数据时间线', 'Health Data Timeline')} />
        {patientSelect}
        <PatientDirectoryStart role="health_manager" actorId={actorId} action={text('查看时间线', 'View timeline')}
          onChoose={patient => openPatient(patient.id)} />
      </Box>
    );
  }

  return (
    <Box>
      <PatientCareLinks role="health_manager" accountId={actorId} patientId={patientId} name={scoped.data?.name} />
      <Typography component="h1" variant="h5" gutterBottom>
        {text('健康数据时间线', 'Health Data Timeline')}
        {alerts.length > 0 && (
          <Badge
            badgeContent={alerts.length}
            color="error"
            sx={{ ml: 2 }}
          >
            <WarningIcon color="error" />
          </Badge>
        )}
      </Typography>
      {patientSelect}
      {/* 操作按钮 */}
      <Box sx={{ mb: 2 }}>
        <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap>
          <Button
            variant="outlined"
            startIcon={<RefreshIcon />}
            onClick={loadHealthData}
            disabled={loading}
          >
            {text('刷新数据', 'Refresh data')}
          </Button>
          <Button
            variant={showAlertsOnly ? "contained" : "outlined"}
            color="error"
            startIcon={<WarningIcon />}
            onClick={toggleAlertsOnly}
            disabled={loading || alerts.length === 0}
          >
            {showAlertsOnly ? text('显示全部数据', 'Show all data') : text('仅显示异常数据', 'Show alerts only')}
          </Button>
        </Stack>
      </Box>

      {error && (
        <Alert severity="error" sx={{ mb: 3 }}>{error}</Alert>
      )}
      {alertsUnavailable && <Alert severity="warning" sx={{ mb: 2 }} action={<Button color="inherit" onClick={loadHealthData} disabled={loading}>{text('重试', 'Retry')}</Button>}>
        {text('预警信息暂时无法读取，不能据此判断没有异常。健康记录仍可查看。', 'Alerts could not be loaded; this does not mean there are no alerts. Health records remain available.')}
      </Alert>}

      {/* 预警提示 */}
      {alerts.length > 0 && !showAlertsOnly && (
        <Alert
          severity="warning"
          sx={{ mb: 3 }}
          action={
            <Button color="inherit" size="small" onClick={toggleAlertsOnly}>
              {text('查看详情', 'View details')}
            </Button>
          }
        >
          {text(`发现 ${alerts.length} 条健康数据异常，请及时查看并处理`, `${alerts.length} abnormal health readings found. Review them promptly.`)}
        </Alert>
      )}

      {/* 时间线组件（导出/分享为诚实提示，后端暂无对应能力） */}
      <HealthDataTimeline
        data={timelineData}
        loading={loading}
        error={error || undefined}
        title={showAlertsOnly ? text('异常记录', 'Alerts') : text('健康记录', 'Health records')}
        maxHeight={600}
        onItemClick={handleTimelineItemClick}
        onExport={handleExport}
        onShare={handleShare}
      />
      <Stack component="nav" direction="row" flexWrap="wrap" gap={1} mt={2} aria-label={text('同一患者', 'Same patient')}>
        <Button onClick={() => navigate('/app/health-manager/monitoring/' + encodeURIComponent(patientId))}>{text('查看监测','Monitoring')}</Button>
        <Button onClick={() => navigate('/app/health-manager/thresholds/' + encodeURIComponent(patientId))}>{text('核对专属阈值','Review thresholds')}</Button>
        <Button onClick={() => navigate('/app/health-manager/follow-ups?patientId=' + encodeURIComponent(patientId))}>{text('查看随访','Follow-ups')}</Button>
        <Button onClick={() => navigate(`/app/health-manager/health-records/${patientId}`)}>{text('查看健康档案', 'View health record')}</Button>
      </Stack>

      {/* 时间线项目详情对话框（展示抓取到的真实字段） */}
      <Dialog open={!!detailItem} onClose={() => setDetailItem(null)} maxWidth="sm" fullWidth>
        <DialogTitle>
          {detailItem
            ? dataTypeLabelMap[healthDataType(detailItem)] ||
              `${detailItem.data_type}记录`
            : text('数据详情', 'Data details')}
        </DialogTitle>
        <DialogContent>
          {detailItem && (
            <Paper variant="outlined" sx={{ p: 2 }}>
              <Typography variant="body1" sx={{ mb: 1 }}>
                <strong>{text('数值：', 'Value: ')}</strong>
                {getDisplayValue(detailItem)}
                {detailItem.data_content?.unit ? ` ${detailItem.data_content.unit}` : ''}
              </Typography>
              <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
                <strong>{text('数据类型：', 'Data type: ')}</strong>{detailItem.data_type}
                {detailItem.data_content?.type ? `（${detailItem.data_content.type}）` : ''}
              </Typography>
              <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
                <strong>{text('测量时间：', 'Recorded: ')}</strong>
                {detailItem.recorded_at ? formatAppDate(detailItem.recorded_at, 'localeZh', { invalid: 'Invalid Date' }) : '-'}
              </Typography>
              {detailItem.source && (
                <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
                  <strong>{text('来源：', 'Source: ')}</strong>{detailItem.source}
                </Typography>
              )}
              {detailItem.recorded_by && (
                <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
                  <strong>{text('记录人ID：', 'Recorded by ID: ')}</strong>{detailItem.recorded_by}
                </Typography>
              )}
              {healthDataQualityFlags(detailItem).length > 0 && <Alert severity="warning" sx={{ my: 1 }}>
                {text('质量待核查：', 'Quality requires review: ')}{healthDataQualityFlags(detailItem).join('、')}{text('。原始数值保留，此标记不代表临床诊断。', '. The original value is preserved; this flag is not a clinical diagnosis.')}
              </Alert>}
              {detailItem.alert_level && (
                <Typography variant="body2" color="error" sx={{ mb: 1 }}>
                  <strong>{text('预警级别：', 'Alert level: ')}</strong>{detailItem.alert_level}
                  {detailItem.alert_message ? `（${detailItem.alert_message}）` : ''}
                </Typography>
              )}
              {detailItem.data_content?.notes && (
                <Typography variant="body2" sx={{ mb: 1 }}>
                  <strong>{text('备注：', 'Notes: ')}</strong>{detailItem.data_content.notes}
                </Typography>
              )}
            </Paper>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDetailItem(null)}>{text('关闭', 'Close')}</Button>
        </DialogActions>
      </Dialog>

      {/* 提示消息（仅用于"功能后端暂未提供"等诚实提示） */}
      <Snackbar
        open={snackbar.open}
        autoHideDuration={5000}
        onClose={handleCloseSnackbar}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      >
        <Alert
          onClose={handleCloseSnackbar}
          severity={snackbar.severity}
          variant="filled"
        >
          {snackbar.message}
        </Alert>
      </Snackbar>
    </Box>
  );
}

export default HealthDataTimelinePage;
