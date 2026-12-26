import PatientCareLinks from '../../components/common/PatientCareLinks';
import { useInterface } from '../../interface/InterfaceProvider';
import { useState, useCallback, useRef } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { Link, useSearchParams } from 'react-router-dom';
import {
  Box,
  Typography,
  Container,
  Paper,
  Grid,
  Card,
  CardContent,
  Button,
  Chip,
  TextField,
  Alert,
  CircularProgress,
} from '@mui/material';
import RecommendIcon from '@mui/icons-material/Recommend';
import FitnessCenterIcon from '@mui/icons-material/FitnessCenter';
import { AppDispatch, RootState } from '../../store';
import { getRecommendations } from '../../store/slices/rehabSlice';
import { Exercise } from '../../types/rehab';
import PatientSelect from '../../components/common/PatientSelect';
import { useScopedPatientOption, type PatientOption } from '../../hooks/usePatientOptions';
import { useAsyncResource } from '../../hooks/useAsyncResource';
import { apiErrorMessage } from '../../services/patientErrors';
import { rehabClinicalWorkbench } from '../../services/rehabClinicalWorkbench';
import { PatientPlanList } from '../RehabPlan/PatientPlans';

/**
 * 训练推荐页面（真实数据版）
 *
 * 数据来源：dispatch 已有的 getRecommendations thunk
 * （GET /rehabilitation/exercises/recommendations，patient_id 为必填查询参数，
 * condition / goal 可选，用于过滤）。
 *
 * 后端不提供推荐历史与训练反馈接口，相关虚构板块已移除；
 * 选中患者后即以当前输入的病症/目标发起真实查询。
 */

// 难度中文映射（后端枚举 easy/medium/hard）
const difficultyLabels: Record<string, string> = {
  easy: '简单',
  medium: '中等',
  hard: '困难',
};

type Staff = { role: string; accountId: string };

function StaffRecommendations({ role, accountId }: Staff) {
  const [params, setParams] = useSearchParams();
  const patientId = params.get('patientId') || '';
  const [chosen, setChosen] = useState<PatientOption | null>(null);
  const selected = chosen?.id === patientId ? chosen : null;
  const scoped = useScopedPatientOption(role, accountId, selected ? '' : patientId);
  const handlePatientChange = (patient: PatientOption | null) => {
    setChosen(patient);
    setParams(patient ? { patientId: patient.id } : {});
  };

  // Reset inputs, requests and save receipts together, including on browser Back.
  return <PatientRecommendations key={patientId} role={role} accountId={accountId}
    patientId={patientId} patient={selected ?? scoped.data} onChange={handlePatientChange} />;
}

function PatientRecommendations({ role, accountId, patientId, patient, onChange }: Staff & {
  patientId: string; patient: PatientOption | null; onChange: (patient: PatientOption | null) => void;
}) {
  const { label: uiLabel, text } = useInterface();
  const dispatch = useDispatch<AppDispatch>();
  const [draftNotice, setDraftNotice] = useState<{ severity: 'info' | 'error' | 'warning'; message: string; uncertain?: boolean } | null>(null);
  const [saving, setSaving] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [saved, setSaved] = useState<Set<string>>(() => new Set());
  const savingRef = useRef(false);

  // 过滤条件（均为可选，后端对应可选查询参数）
  const [condition, setCondition] = useState('');
  const [goal, setGoal] = useState('');

  const [criteria, setCriteria] = useState<{ condition: string; goal: string } | null>(null);
  const load = useCallback(async (signal: AbortSignal) => {
    if (!criteria) return [];
    const request = dispatch(getRecommendations({ patientId, ...criteria }));
    const abort = () => request.abort();
    signal.addEventListener('abort', abort, { once: true });
    try {
      const result = await request.unwrap();
      if (!Array.isArray(result)) throw new Error('推荐接口返回的数据格式无效');
      return result;
    } finally { signal.removeEventListener('abort', abort); }
  }, [dispatch, patientId, criteria]);
  const { data, loading, error } = useAsyncResource(load, !!patientId && !!criteria);
  const recommendations = data ?? [];
  const submitCriteria = () => setCriteria({ condition: condition.trim(), goal: goal.trim() });

  const hasPatient = !!patientId;

  return (
    <Container maxWidth="lg">
      <Paper sx={{ p: 3, mb: 3 }}>
        <Box sx={{ display: 'flex', alignItems: 'center', mb: 2 }}>
          <RecommendIcon color="primary" sx={{ mr: 2, fontSize: 32 }} />
          <Typography variant="h5" component="h1">
            {uiLabel("训练推荐")}{' '}</Typography>
        </Box>
        <Typography variant="body1" color="text.secondary" paragraph>
          AI 建议，非处方
        </Typography>

        {/* 查询控件：患者（必填，后端 patient_id 必填） + 病症/目标（可选过滤） */}
        <Grid container spacing={2} alignItems="center">
          <Grid item xs={12} sm={4}>
            <PatientSelect fullWidth label={uiLabel("选择患者")} role={role} actorId={accountId}
              value={patientId ? (patient ?? { id: patientId, name: patientId }) : undefined}
              onChange={onChange} />
          </Grid>
          <Grid item xs={12} sm={3}>
            <TextField
              fullWidth
              label={uiLabel("病症（可选）")}
              disabled={!hasPatient}
              value={condition}
              onChange={(e) => setCondition(e.target.value)}
            />
          </Grid>
          <Grid item xs={12} sm={3}>
            <TextField
              fullWidth
              label={uiLabel("康复目标（可选）")}
              disabled={!hasPatient}
              value={goal}
              onChange={(e) => setGoal(e.target.value)}
            />
          </Grid>
          <Grid item xs={12} sm={2}>
            <Button
              variant="contained"
              fullWidth
              disabled={!hasPatient || loading}
              onClick={submitCriteria}
            >
              {uiLabel("查询推荐")}
            </Button>
          </Grid>
        </Grid>


      </Paper>

      {/* 未选择患者 */}
      {!hasPatient || !criteria ? (
        <Paper sx={{ p: 4, textAlign: 'center' }}>
          <Typography variant="body1">{hasPatient ? text('核对患者和目标后，点击「查询推荐」。', 'Check the patient and goal, then request recommendations.') : text('请先选择患者以获取训练推荐', 'Select a patient first.')}</Typography>
        </Paper>
      ) : (
        <>
          {/* 错误状态 */}
          {!!error && <Alert severity="error" sx={{ mb: 3 }}>{typeof error === 'string' ? error : apiErrorMessage(error, '获取推荐运动失败')}</Alert>}

          {/* 加载状态 */}
          {loading && (
            <Box display="flex" justifyContent="center" my={4}>
              <CircularProgress />
            </Box>
          )}

          {/* 空状态 */}
          {!loading && !error && recommendations.length === 0 && (
            <Paper sx={{ p: 4, textAlign: 'center' }}>
              <Typography variant="body1">暂无匹配的训练推荐</Typography>
            </Paper>
          )}

          {/* 真实推荐结果 */}
          {!loading && recommendations.length > 0 && (
            <Grid container spacing={3}>
              {recommendations.map((exercise: Exercise, index: number) => {
                const exerciseId = String(exercise.id ?? exercise._id ?? '');
                const catalogId = exercise.source !== 'configured_model' && /^[0-9a-f]{24}$/i.test(exerciseId);
                const saveKey = JSON.stringify([criteria, exerciseId, exercise.name, exercise.description]);
                return (
                  <Grid item xs={12} md={6} key={`${exerciseId}-${index}`} sx={{ minWidth: 0 }}>
                    <Card sx={{ height: '100%' }}>
                      <CardContent>
                        <Box sx={{ display: 'flex', alignItems: 'center', mb: 1 }}>
                          <FitnessCenterIcon color="primary" sx={{ mr: 1 }} />
                          <Typography variant="h6">{exercise.name}</Typography>
                        </Box>

                        <Typography variant="body2" color="text.secondary" paragraph sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                          {exercise.description || '暂无描述'}
                        </Typography>

                        <Box sx={{ display: 'flex', gap: 2, mb: 2, flexWrap: 'wrap' }}>
                          <Typography variant="body2">
                            <strong>{uiLabel("难度:")}</strong>{' '}
                            {exercise.difficulty
                              ? difficultyLabels[exercise.difficulty] || exercise.difficulty
                              : '未标注'}
                          </Typography>
                          <Typography variant="body2">
                            <strong>时长:</strong>{' '}
                            {exercise.duration_minutes != null ? `${exercise.duration_minutes} 分钟` : '未标注'}
                          </Typography>
                          {exercise.body_part && (
                            <Typography variant="body2">
                              <strong>{uiLabel("部位:")}</strong> {exercise.body_part}
                            </Typography>
                          )}
                        </Box>

                        <Box sx={{ mb: 2 }}>
                          {exerciseId && (
                            <Chip
                              size="small"
                              label={exercise.source === 'configured_model' ? `模型 ${exercise.model || ''}`.trim() : `ID: ${exerciseId}`}
                              variant="outlined"
                              sx={{ mr: 0.5 }}
                            />
                          )}
                        </Box>

                        <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
                          {(role === 'doctor' || role === 'health_manager') && <Button
                            variant="outlined"
                            disabled={saving || uncertain || saved.has(saveKey) || !criteria.goal || goal.trim() !== criteria.goal || condition.trim() !== criteria.condition}
                            onClick={async () => {
                              if (savingRef.current || uncertain || saved.has(saveKey)) return;
                              savingRef.current = true;
                              setSaving(true);
                              setDraftNotice(null);
                              try {
                                const { data: receipt } = await rehabClinicalWorkbench.create(patientId, {
                                  name: exercise.name || '待核对的训练建议',
                                  description: `模型参考，尚未发布，不能当作已签署处方。${exercise.description || ''}`.slice(0, 5000),
                                  goal: criteria.goal,
                                  start_date: new Date().toISOString(),
                                }, criteria.condition || undefined);
                                if (!receipt || typeof receipt._id !== 'string' || !receipt._id.trim()
                                  || receipt.patient_id !== patientId || receipt.status !== 'draft') {
                                  throw new Error('草稿回执不完整或与当前患者不匹配');
                                }
                                setSaved(previous => new Set(previous).add(saveKey));
                                setDraftNotice({ severity: 'info', message: '已存为未发布草稿，患者暂不可见。请在康复方案中核对后发布。' });
                              } catch (error) {
                                const status = (error as { response?: { status?: number } })?.response?.status;
                                if (!status || status === 408 || status >= 500) {
                                  setUncertain(true);
                                  setDraftNotice({ severity: 'warning', uncertain: true, message: '保存结果无法确认。为避免重复创建，请先到该患者的康复方案列表核对，确认后再操作。' });
                                } else {
                                  setDraftNotice({ severity: 'error', message: apiErrorMessage(error, '保存草稿失败，请核对患者及权限后重试。') });
                                }
                              } finally {
                                savingRef.current = false;
                                setSaving(false);
                              }
                            }}
                          >
                            {saved.has(saveKey) ? '已存为草稿' : saving ? '正在保存…' : '存为未发布草稿'}
                          </Button>}
                          {catalogId ? <Button
                            variant="contained"
                            component={Link}
                            to={`/app/exercises/${exerciseId}`}
                          >
                            {uiLabel("查看详情")}</Button> : exercise.source === 'configured_model' &&
                            <Typography variant="body2" color="text.secondary">模型建议没有动作库详情，请核对内容。</Typography>}
                        </Box>
                      </CardContent>
                    </Card>
                  </Grid>
                );
              })}
            </Grid>
          )}
        </>
      )}

      {draftNotice && <Alert severity={draftNotice.severity} sx={{ mt: 2 }}>
        {draftNotice.message}{draftNotice.uncertain && <> <Button component={Link} to={`/app/rehab-plans?${new URLSearchParams({ patientId })}`}>核对方案列表</Button></>}
      </Alert>}
      {hasPatient && !goal.trim() && (role === 'doctor' || role === 'health_manager') && <Alert severity="info" sx={{ mt: 2 }}>填写康复目标后，才能把一条建议存成未发布草稿。</Alert>}
      {role === 'admin'
        ? <Button component={Link} to="/app/rehab-plans" sx={{ mt: 2 }}>{uiLabel('康复计划')}</Button>
        : <PatientCareLinks role={role} accountId={accountId} patientId={patientId} />}
    </Container>
  );
}

export default function ExerciseRecommendations() {
  const actor = useSelector((state: RootState) => state.auth.user);
  if (actor?.role === 'patient') return <PatientPlanList />;
  return actor ? <StaffRecommendations key={JSON.stringify([actor.role, actor.id])} role={actor.role} accountId={actor.id} /> : null;
}
