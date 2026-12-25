import PatientCareLinks from '../../components/common/PatientCareLinks';
import AssessmentDraft from './AssessmentDraft';
import PatientDirectoryStart from '../../components/common/PatientDirectoryStart';
import { useInterface } from '../../interface/InterfaceProvider';
import React, { useState, useCallback } from 'react';
import { useSelector } from 'react-redux';
import { useSearchParams } from 'react-router-dom';
import {
  Box,
  Typography,
  Container,
  Paper,
  Card,
  CardContent,
  List,
  ListItem,
  ListItemText,
  Button,
  Alert,
  CircularProgress,
  Stack,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Divider,
} from '@mui/material';
import AssessmentIcon from '@mui/icons-material/Assessment';
import { formatAppDate } from '../../utils/dateTime';
import api from '../../services/httpClient';
import { patientClinical } from '../../services/patientClinical';
import { apiErrorMessage } from '../../services/patientErrors';
import PatientSelect from '../../components/common/PatientSelect';
import { useAsyncResource } from '../../hooks/useAsyncResource';
import { useScopedPatientOption, type PatientOption } from '../../hooks/usePatientOptions';
import type { RootState } from '../../store';

interface AssessmentRecord {
  _id?: string;
  id?: string;
  patient_id?: string;
  plan_id?: string | null;
  practitioner_id?: string | null;
  assessment_type?: string; // initial / follow_up / discharge
  range_of_motion?: Record<string, number> | null;
  muscle_strength?: Record<string, number> | null;
  pain_level?: Record<string, number> | null;
  functional_status?: Record<string, number> | null;
  notes?: string | null;
  scores?: Record<string, number> | null;
  created_at?: string;
  updated_at?: string;
}

// 评估类型中文映射（后端枚举：initial, follow_up, discharge）
const assessmentTypeLabels: Record<string, string> = {
  initial: '初期评估',
  follow_up: '随访评估',
  discharge: '出院评估',
};

// 把 { 左肩前屈: 90, ... } 这类指标字典渲染为 "key: value" 行
const renderMetricDict = (dict?: Record<string, number> | null): string[] => {
  if (!dict || typeof dict !== 'object') return [];
  return Object.entries(dict)
    .filter(([, v]) => v !== null && v !== undefined)
    .map(([k, v]) => `${k}: ${v}`);
};

const PAGE_SIZE = 20;

interface ReviewedReport {
  id: string;
  filename: string;
  report_date: string;
  review_current: boolean;
  findings: Array<{ label: string; value: string; unit: string }>;
}

function PatientReports() {
  const { label: uiLabel } = useInterface();
  const load = useCallback(async (signal: AbortSignal) => {
    const patientId = await patientClinical.selfId(signal);
    const { data } = await api.get<{ reports: ReviewedReport[] }>(
      `/clinical/patients/${encodeURIComponent(patientId)}/reports`, { signal },
    );
    if (!Array.isArray(data?.reports)) throw new Error('报告接口返回的数据格式无效');
    return data.reports.filter(report => report.review_current === true);
  }, []);
  const { data, error, loading, reload } = useAsyncResource(load);
  return <Container maxWidth="lg"><Stack spacing={2}>
    <Typography variant="h5" component="h1">{uiLabel("康复评估报告")}</Typography>
    {loading && <CircularProgress size={24} aria-label={uiLabel("正在读取报告")} />}
    {!!error && <Alert severity="error" action={<Button onClick={reload}>{uiLabel("重试")}</Button>}>
      {apiErrorMessage(error, '无法读取报告')}
    </Alert>}
    {data?.length === 0 && <Alert severity="info">{uiLabel("目前没有已通过审核的报告。")}</Alert>}
    {data?.map(report => <Paper key={report.id} variant="outlined" sx={{ p: 2.5, borderRadius: '20px', overflowWrap: 'anywhere' }}><Stack spacing={1}>
      <Typography variant="h6">{report.filename}</Typography>
      <Typography color="text.secondary">{uiLabel("报告日期：")}{formatAppDate(report.report_date, 'day')}</Typography>
      {report.findings?.map((finding, index) => <Stack key={`${finding.label}:${index}`}
        direction="row" alignItems="baseline" justifyContent="space-between" flexWrap="wrap"
        sx={{ borderTop: 1, borderColor: 'divider', pt: 1.5, gap: 1 }}>
        <Typography>{finding.label}</Typography>
        <Typography color="primary" sx={{ fontWeight: 700, fontSize: '1.35rem', fontVariantNumeric: 'tabular-nums' }}>
          {finding.value}<Typography component="span" variant="body2" color="text.secondary">{finding.unit ? ` ${finding.unit}` : ''}</Typography>
        </Typography>
      </Stack>)}
    </Stack></Paper>)}
  </Stack></Container>;
}

function AssessmentWorkspace({ role, accountId }: { role: string; accountId: string }) {
  const { label: uiLabel, text } = useInterface();
  const [searchParams, setSearchParams] = useSearchParams();
  const requested = searchParams.get('patientId') || '';
  const [chosen, setChosen] = useState<PatientOption | null>(null);
  const scoped = useScopedPatientOption(role, accountId, chosen?.id === requested ? '' : requested);
  const changePatient = (patient: PatientOption | null) => {
    setChosen(patient);
    setSearchParams(patient ? { patientId: patient.id } : {});
  };

  return <Container maxWidth="lg">
    <Paper sx={{ p: 3, mb: 3 }}>
      <Stack direction="row" alignItems="center" spacing={2}>
        <AssessmentIcon color="primary" />
        <Typography variant="h5" component="h1">{uiLabel("康复评估报告")}</Typography>
      </Stack>
      <Box sx={{ maxWidth: 420, mt: 2 }}>
        <PatientSelect fullWidth label={uiLabel("选择患者")} role={role} actorId={accountId}
          value={requested ? (chosen?.id === requested ? chosen : scoped.data ?? { id: requested, name: requested }) : undefined}
          onChange={changePatient} />
      </Box>
    </Paper>
    <PatientCareLinks role={role} accountId={accountId} patientId={requested} />
    {!requested && <PatientDirectoryStart role={role} actorId={accountId} action={text('查看评估', 'Assessments')} onChoose={changePatient} />}
    {requested && <AssessmentRecords key={requested} patientId={requested} canDraft={role === "doctor" || role === "health_manager"} patient={chosen?.id === requested ? chosen.name : scoped.data?.name || requested} />}
  </Container>;
}

function AssessmentRecords({ patientId, patient, canDraft }: { patientId: string; patient:string; canDraft:boolean }) {
  const { label: uiLabel } = useInterface();
  const [page, setPage] = useState(0);
  const [assessmentId, setAssessmentId] = useState('');
  const [draft,setDraft] = useState(false);
  const close = () => { setDraft(false); setAssessmentId(''); };
  const loadAssessments = useCallback(async (signal: AbortSignal) => {
    const { data } = await api.get<AssessmentRecord[]>(
      `/rehabilitation/patients/${encodeURIComponent(patientId)}/assessments`,
      { params: { skip: page * PAGE_SIZE, limit: PAGE_SIZE + 1 }, signal },
    );
    if (!Array.isArray(data)) throw new Error('评估接口返回的数据格式无效');
    return { records: data.slice(0, PAGE_SIZE), hasNext: data.length > PAGE_SIZE };
  }, [patientId, page]);
  const { data, loading, error, reload } = useAsyncResource(loadAssessments);
  const assessments = data?.records ?? [];

  const loadDetail = useCallback(async (signal: AbortSignal) => {
    const { data: record } = await api.get<AssessmentRecord>(`/rehabilitation/assessments/${encodeURIComponent(assessmentId)}`, { signal });
    if (record?.patient_id !== patientId || String(record._id ?? record.id) !== assessmentId) {
      throw new Error('评估记录与当前选择不一致');
    }
    return record;
  }, [assessmentId, patientId]);
  const { data: detail, loading: detailLoading, error: detailError, reload: retryDetail } =
    useAsyncResource(loadDetail, Boolean(assessmentId));

  // 格式化时间
  const formatTime = (iso?: string): string =>
    formatAppDate(iso, 'minute', { assumeUtc: true, empty: '未知时间', invalid: iso ? String(iso) : '未知时间' });

  return (
    <>
        <Card>
          <CardContent>
            <Typography variant="h6" gutterBottom>
              {uiLabel("评估记录")}{' '}</Typography>

            {/* 加载状态 */}
            {loading && (
              <Box display="flex" justifyContent="center" my={3}>
                <CircularProgress />
              </Box>
            )}

            {/* 错误状态 */}
            {!!error && <Alert severity="error" sx={{ mb: 2 }} action={<Button onClick={reload}>{uiLabel("重试")}</Button>}>
              {apiErrorMessage(error, '获取评估记录失败')}
            </Alert>}

            {/* 空状态 */}
            {!loading && !error && assessments.length === 0 && (
              <Typography variant="body2" color="text.secondary" sx={{ py: 3, textAlign: 'center' }}>
                {uiLabel("该患者暂无评估记录")}
              </Typography>
            )}

            {/* 真实评估记录列表 */}
            {!loading && assessments.length > 0 && (
              <List>
                {assessments.map((item) => {
                  const assessmentId = String(item._id ?? item.id ?? '');
                  return (
                    <ListItem
                      key={assessmentId}
                      divider
                      secondaryAction={
                        <Button
                          variant="outlined"
                          size="small"
                          onClick={() => setAssessmentId(assessmentId)}
                          disabled={!assessmentId}
                        >
                          {uiLabel("查看详情")}{' '}</Button>
                      }
                    >
                      <ListItemText
                        primary={assessmentTypeLabels[item.assessment_type || ''] || item.assessment_type || uiLabel("评估记录")}
                        secondary={formatTime(item.created_at)}
                      />
                    </ListItem>
                  );
                })}
              </List>
            )}
            {(page > 0 || data?.hasNext) && <Stack direction="row" spacing={2} alignItems="center" justifyContent="center">
              <Button disabled={loading || page === 0} onClick={() => setPage(page - 1)}>{uiLabel("上一页")}</Button>
              <Typography variant="body2">第 {page + 1} 页</Typography>
              <Button disabled={loading || !data?.hasNext} onClick={() => setPage(page + 1)}>{uiLabel("下一页")}</Button>
            </Stack>}
          </CardContent>
        </Card>

      {/* 评估详情对话框 */}
      <Dialog open={Boolean(assessmentId)} onClose={close} maxWidth={draft ? "md" : "sm"} fullWidth sx={{"& .MuiDialog-paper":{mx:{xs:1,sm:4},width:{xs:"calc(100% - 16px)",sm:"calc(100% - 64px)"}}}} className={draft ? "assessment-print" : undefined} aria-labelledby="assessment-title">
        {draft && detail ? <AssessmentDraft id={assessmentId} patientId={patientId} patient={patient}
          phase={assessmentTypeLabels[detail.assessment_type || ""] || "康复评估"} back={() => setDraft(false)} close={close} /> : <>
        <DialogTitle id="assessment-title">{uiLabel("评估详情")}</DialogTitle>
        <DialogContent>
          {detailLoading && (
            <Box display="flex" justifyContent="center" my={3}>
              <CircularProgress />
            </Box>
          )}
          {!!detailError && <Alert severity="error" action={<Button onClick={retryDetail}>{uiLabel("重试")}</Button>}>
            {apiErrorMessage(detailError, '获取评估详情失败')}
          </Alert>}
          {!detailLoading && detail && (
            <List dense>
              <ListItem>
                <ListItemText primary={uiLabel("评估类型")} secondary={assessmentTypeLabels[detail.assessment_type || ''] || detail.assessment_type || uiLabel("未知")} />
              </ListItem>
              <ListItem>
                <ListItemText primary={uiLabel("评估时间")} secondary={formatTime(detail.created_at)} />
              </ListItem>
              {(() => {
                // 指标字典逐项如实展示，缺失即为"暂无数据"，不做填充
                const groups: { title: string; lines: string[] }[] = [
                  { title: '关节活动度', lines: renderMetricDict(detail.range_of_motion) },
                  { title: '肌肉力量', lines: renderMetricDict(detail.muscle_strength) },
                  { title: '疼痛指数', lines: renderMetricDict(detail.pain_level) },
                  { title: '功能状态', lines: renderMetricDict(detail.functional_status) },
                  { title: '历史计算分（缺项可能含默认值，报告草稿不采用）', lines: renderMetricDict(detail.scores) },
                ];
                return groups.map((g) => (
                  <React.Fragment key={g.title}>
                    <Divider />
                    <ListItem>
                      <ListItemText
                        primary={g.title}
                        secondary={g.lines.length > 0 ? g.lines.join('；') : uiLabel("暂无数据")}
                      />
                    </ListItem>
                  </React.Fragment>
                ));
              })()}
              <Divider />
              <ListItem>
                <ListItemText primary={uiLabel("备注")} secondary={detail.notes || '暂无备注'} />
              </ListItem>
            </List>
          )}
          {canDraft && detail && <Typography variant="caption" color="text.secondary">生成时可能由外部模型处理指标类别和变化方向，不发送姓名、项目原文、数值或备注。草稿仅供医护复核。</Typography>}
        </DialogContent>
        <DialogActions>
          {canDraft && detail && <Button autoFocus variant="contained" onClick={()=>setDraft(true)}>AI 生成报告</Button>}
          <Button onClick={close}>{uiLabel("关闭")}</Button>
        </DialogActions>
        </>}
      </Dialog>
    </>
  );
}

export default function RehabAssessment() {
  const actor = useSelector((state: RootState) => state.auth.user);
  if (actor?.role === 'patient') return <PatientReports key={actor.id} />;
  return actor ? <AssessmentWorkspace key={`${actor.role}:${actor.id}`} role={actor.role} accountId={actor.id} /> : null;
}
