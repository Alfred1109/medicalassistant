import { useInterface } from '../../interface/InterfaceProvider';
import { formatAppDate } from '../../utils/dateTime';
import React from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { useParams, useNavigate, useLocation, Link } from 'react-router-dom';
import {
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  Container,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  Divider,
  Alert,
  Grid,
  IconButton,
  LinearProgress,
  Paper,
  Typography,
} from '@mui/material';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import DeleteIcon from '@mui/icons-material/Delete';
import EditIcon from '@mui/icons-material/Edit';
import FitnessCenterIcon from '@mui/icons-material/FitnessCenter';
import InfoIcon from '@mui/icons-material/Info';

import { usePageBack } from '../../components/Layout/useWorkspaceHistory';
import { planStatusLabel } from './planStatus';
import { PlanPatient } from './PlanPatient';
import type { RootState, AppDispatch } from '../../store';
import { deleteRehabPlan } from '../../store/slices/rehabSlice';
import { type Exercise, type RehabPlan } from '../../types/rehab';
import { useAsyncResource } from '../../hooks/useAsyncResource';
import httpClient from '../../services/httpClient';
import { apiErrorMessage } from '../../services/patientErrors';
import { rehabClinicalWorkbench, type ClinicalPlan } from '../../services/rehabClinicalWorkbench';
import { interventionLabels } from '../../utils/rehabClinicalWorkbench';

type PlanDetail = RehabPlan & Pick<ClinicalPlan, 'active_draft_version_id' | 'published_version_id' | 'has_publication_history'>;

function PlanPrescription({ plan, id, refresh }: { plan: PlanDetail; id: string; refresh: () => void }) {
  const { label } = useInterface();
  const publishedId = ['archived', 'cancelled', 'canceled'].includes(plan.status) ? null : plan.published_version_id;
  const draftId = plan.active_draft_version_id;
  const load = React.useCallback(async (signal: AbortSignal) => {
    const { data } = await rehabClinicalWorkbench.draft(id, signal);
    const { published, draft } = data;
    if (data.plan_id !== id || (published?.version_id ?? null) !== (publishedId ?? null) ||
        (draft?.id ?? null) !== (draftId ?? null) || (published && published.id !== id) ||
        [published, draft].some(version => version && (!version.content?.name ||
          !Array.isArray(version.items) || version.items.some(item => !item?.name)))) {
      throw new Error('处方版本不一致');
    }
    return data;
  }, [id, publishedId, draftId]);
  const { data, error, loading } = useAsyncResource(load, Boolean(publishedId || draftId));
  if (loading) return <LinearProgress aria-label={label('正在读取处方')} />;
  if (error) return <Alert severity="error" action={<Button onClick={refresh}>{label('重试')}</Button>}>
    {label('处方已变更或暂不可用，请重新读取。')}
  </Alert>;
  if (!data) return <Typography color="text.secondary">
    {label(plan.has_publication_history || plan.published_version_id ? '当前无已发布处方' : '尚未发布处方')}
  </Typography>;
  return <>
    {[data.published, data.draft].map((version, index) => version && (
      <Box key={index} sx={{ mb: 2, overflowWrap: 'anywhere' }}>
        <Typography component="h3" variant="subtitle1" fontWeight={600}>
          {label(index === 0 ? '已发布处方' : '处方草稿 · 未发布')} · {version.content.name}
        </Typography>
        {version.items.map((item, i) => <Box key={item.item_id || i}
          sx={{ display: 'flex', alignItems: 'baseline', gap: 1, mt: 1 }}>
          <Chip size="small" label={label(interventionLabels[item.intervention_type] || '其他')} />
          <Typography>{item.name}</Typography>
        </Box>)}
        {!version.items.length && <Typography color="text.secondary">{label('暂无处方项目')}</Typography>}
      </Box>
    ))}
  </>;
}

const RehabPlanDetail: React.FC = () => {
  const { label: uiLabel } = useInterface();
  const { id } = useParams<{ id: string }>();
  const actor = useSelector((s: RootState) => s.auth.user);
  const { returnTo: goList } = usePageBack();
  const [deleting, setDeleting] = React.useState(false);
  const dispatch = useDispatch<AppDispatch>();
  const navigate = useNavigate();
  const { state } = useLocation();
  const returnTo = typeof state?.returnTo === 'string' && state.returnTo.split('?')[0] === '/app/rehab-plans'
    ? state.returnTo : '/app/rehab-plans';

  const validId = Boolean(id && id !== 'undefined' && id !== 'null');
  const load = React.useCallback(async (signal: AbortSignal) => {
    const { data } = await httpClient.get<PlanDetail>(`/rehabilitation/plans/${encodeURIComponent(id || '')}`, { signal });
    if (!data || (data._id ?? data.id) !== id) throw new Error('康复方案响应异常');
    return data;
  }, [id, actor?.id]);
  const { data: selectedPlan, loading, error, reload } = useAsyncResource(load, validId);

  const [deleteDialogOpen, setDeleteDialogOpen] = React.useState(false);

  React.useEffect(() => {
    if (!validId) navigate(returnTo);
  }, [validId, navigate, returnTo]);

  const [deleteError, setDeleteError] = React.useState<string | null>(null);

  const handleDeleteClick = () => {
    setDeleteError(null);
    setDeleteDialogOpen(true);
  };

  const handleDeleteCancel = () => {
    setDeleteDialogOpen(false);
  };

  const handleDeleteConfirm = async () => {
    if (!id || deleting) return;
    setDeleteError(null);
    setDeleting(true);
    try {
      await dispatch(deleteRehabPlan(id)).unwrap();
      goList(returnTo);
    } catch (err) {
      setDeleteError(typeof err === 'string' ? err : apiErrorMessage(err, '删除康复方案失败，请重试。'));
    } finally {
      setDeleting(false);
      setDeleteDialogOpen(false);
    }
  };

  const formatDate = (dateString: string | undefined) => {
    return formatAppDate(dateString, 'minute', { assumeUtc: true, empty: uiLabel('未记录'), invalid: uiLabel('日期无效') });
  };

  if (error) return <Alert severity="error" action={<Button onClick={reload}>{uiLabel("重试")}</Button>}>
    {apiErrorMessage(error, '无法读取康复方案，请重试。')}
  </Alert>;

  if (loading || !selectedPlan || (selectedPlan._id ?? selectedPlan.id) !== id) {
    return (
      <Box sx={{ width: '100%', mt: 4 }}>
        <LinearProgress />
      </Box>
    );
  }

  const exercises = Array.isArray(selectedPlan.exercises) ? selectedPlan.exercises : [];

  return (
    <Container maxWidth="lg" sx={{ mt: 4, mb: 4 }}>
      <Box sx={{ mb: 3 }}>
        <Button
          startIcon={<ArrowBackIcon />}
          onClick={() => goList(returnTo)}
          sx={{ mb: 2 }}
        >
          {uiLabel("返回康复方案列表")}{' '}</Button>

        <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', overflowWrap: 'anywhere' }}>
          <Typography variant="h4" component="h1" gutterBottom>
            {selectedPlan.name || selectedPlan.title || uiLabel('未命名方案')}
          </Typography>
          <Box>
            <IconButton
              color="primary"
              aria-label={uiLabel("编辑康复方案")}
              onClick={() => navigate(`/app/rehab-plans/edit/${id}`, {state:{returnTo}})}
              sx={{ mr: 1 }}
            >
              <EditIcon />
            </IconButton>
            <IconButton color="error" aria-label={uiLabel("删除康复方案")} onClick={handleDeleteClick}>
              <DeleteIcon />
            </IconButton>
          </Box>
        </Box>
        {deleteError && <Alert severity="error" sx={{ mb: 2 }}>{deleteError}</Alert>}

        <Chip
          label={uiLabel(planStatusLabel(selectedPlan.status))}
          color={selectedPlan.status === 'active' ? 'success' : 'default'}
          size="small"
        />
        <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
          {uiLabel("创建时间:")}{' '}{formatDate(selectedPlan.created_at ?? selectedPlan.createdAt)}
        </Typography>
      </Box>

      {actor?.role === 'admin'
        ? selectedPlan.patient_id && <PlanPatient actorId={actor.id} patientId={selectedPlan.patient_id} />
        : <Button variant="contained" component={Link} to={{ pathname: '/app/rehab-plans',
            search: new URLSearchParams({ patientId: selectedPlan.patient_id || '', planId: id! }).toString() }}>
            {uiLabel('进入方案工作台编辑处方')}
          </Button>}
      <Box sx={{ pt: 2 }}>
        <Grid container spacing={3}>
          <Grid item xs={12} md={4}>
            <Card sx={{ mb: 3, borderRadius: 2 }}>
              <CardContent sx={{ overflowWrap: 'anywhere' }}>
                <Typography variant="h6" component="h2" gutterBottom>
                  {uiLabel("方案基础资料")}{' '}</Typography>
                <Divider sx={{ mb: 2 }} />

                <Typography variant="body1" paragraph>
                  {selectedPlan.description || uiLabel('暂无描述信息。')}
                </Typography>

                {[
                  ['康复目标', selectedPlan.goal],
                  ['病症/康复需求', selectedPlan.condition],
                  ['开始时间', formatDate(selectedPlan.start_date ?? selectedPlan.startDate)],
                  ['结束时间', selectedPlan.end_date || selectedPlan.endDate ? formatDate(selectedPlan.end_date ?? selectedPlan.endDate) : null],
                  ['总体安排', selectedPlan.frequency],
                ].map(([label, value]) => value && <Box key={label} sx={{ mt: 1 }}>
                  <Typography variant="caption" color="text.secondary">{uiLabel(label!)}</Typography>
                  <Typography>{value}</Typography>
                </Box>)}
              </CardContent>
            </Card>

            {selectedPlan.patient_id && <Button
              component={Link} fullWidth variant="outlined"
              to={{ pathname: '/app/exercise-recommendations',
                search: new URLSearchParams({ patientId: selectedPlan.patient_id }).toString() }}
              sx={{ mb: 3 }}>
              {uiLabel('查看训练推荐')}
            </Button>}
          </Grid>

          <Grid item xs={12} md={8}>
            <Paper sx={{ p: 2, borderRadius: 2 }}>
              <Box sx={{ display: 'flex', alignItems: 'center', mb: 2 }}>
                <FitnessCenterIcon color="primary" sx={{ mr: 1 }} />
                <Typography variant="h6" component="h2">
                  {uiLabel("康复处方")}{' '}</Typography>
              </Box>
              <Divider sx={{ mb: 2 }} />

              <PlanPrescription key={id} plan={selectedPlan} id={id!} refresh={reload} />
              {exercises.length > 0 && (
                <Box sx={{ mt: 2 }}>
                  <Typography component="h3" variant="subtitle1" gutterBottom>{uiLabel('基础方案练习')}</Typography>
                  {exercises.map((exercise: Exercise) => (
                    <Card
                      key={exercise.id || exercise._id}
                      sx={{
                        mb: 2,
                        borderRadius: 1,
                        border: '1px solid',
                        borderColor: 'divider',
                        bgcolor: 'background.paper',
                      }}
                    >
                      <CardContent sx={{
                        display: 'flex',
                        alignItems: 'flex-start',
                        '&:last-child': { pb: 2 }
                      }}>
                        <Box sx={{ flexGrow: 1 }}>
                          <Typography variant="subtitle1" sx={{ fontWeight: 'medium' }}>
                            {exercise.name}
                          </Typography>

                          <Typography variant="body2" color="text.secondary" paragraph>
                            {exercise.description}
                          </Typography>

                          <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1 }}>
                            {exercise.body_part && (
                              <Chip
                                key={`bodypart-${exercise.id}`}
                                label={exercise.body_part}
                                size="small"
                                variant="outlined"
                              />
                            )}

                            {exercise.difficulty && (
                              <Chip
                                key={`difficulty-${exercise.id}`}
                                label={exercise.difficulty}
                                size="small"
                                variant="outlined"
                                color={
                                  exercise.difficulty === 'easy' ? 'success' :
                                  exercise.difficulty === 'medium' ? 'warning' : 'error'
                                }
                              />
                            )}

                            {exercise.scheduledDate && (
                              <Chip
                                key={`scheduled-${exercise.id}`}
                                label={`预定日期: ${formatDate(exercise.scheduledDate)}`}
                                size="small"
                                variant="outlined"
                                icon={<InfoIcon />}
                              />
                            )}
                          </Box>

                          {(exercise.sets && exercise.sets > 0) && (exercise.repetitions && exercise.repetitions > 0) && (
                            <Typography variant="body2" color="text.primary" sx={{ mt: 1 }}>
                              {exercise.sets} {uiLabel("组 ×")}{' '}{exercise.repetitions} 次
                            </Typography>
                          )}
                        </Box>
                      </CardContent>
                    </Card>
                  ))}
                </Box>
              )}
            </Paper>
          </Grid>
        </Grid>
      </Box>

      {/* 确认删除对话框 */}
      <Dialog
        open={deleteDialogOpen}
        onClose={deleting ? undefined : handleDeleteCancel}
      >
        <DialogTitle>{uiLabel("删除康复方案")}</DialogTitle>
        <DialogContent>
          <DialogContentText>
            {uiLabel("确定要删除\"")}{selectedPlan.name}{uiLabel("\"康复方案吗？此操作无法撤销。")}
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button autoFocus disabled={deleting} onClick={handleDeleteCancel}>{uiLabel("取消")}</Button>
          <Button disabled={deleting} onClick={handleDeleteConfirm} color="error">
            {uiLabel("删除")}{' '}</Button>
        </DialogActions>
      </Dialog>

    </Container>
  );
};

export default RehabPlanDetail;
