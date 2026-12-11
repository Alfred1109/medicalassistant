import { useInterface } from '../../interface/InterfaceProvider';
import { formatAppDate } from '../../utils/dateTime';
import React from 'react';
import { useDispatch } from 'react-redux';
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
import AddIcon from '@mui/icons-material/Add';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import DeleteIcon from '@mui/icons-material/Delete';
import EditIcon from '@mui/icons-material/Edit';
import FitnessCenterIcon from '@mui/icons-material/FitnessCenter';
import InfoIcon from '@mui/icons-material/Info';

import { AppDispatch } from '../../store';
import { deleteRehabPlan } from '../../store/slices/rehabSlice';
import { type Exercise, type RehabPlan } from '../../types/rehab';
import ExerciseRecommendation from '../../components/Rehabilitation/ExerciseRecommendation';
import { useAsyncResource } from '../../hooks/useAsyncResource';
import httpClient from '../../services/httpClient';
import { apiErrorMessage } from '../../services/patientErrors';

const RehabPlanDetail: React.FC = () => {
  const { label: uiLabel } = useInterface();
  const { id } = useParams<{ id: string }>();
  const dispatch = useDispatch<AppDispatch>();
  const navigate = useNavigate();
  const { state } = useLocation();
  const returnTo = typeof state?.returnTo === 'string' && state.returnTo.split('?')[0] === '/app/rehab-plans'
    ? state.returnTo : '/app/rehab-plans';

  const validId = Boolean(id && id !== 'undefined' && id !== 'null');
  const load = React.useCallback(async (signal: AbortSignal) => {
    const { data } = await httpClient.get<RehabPlan>(`/rehabilitation/plans/${encodeURIComponent(id || '')}`, { signal });
    if (!data || (data._id ?? data.id) !== id) throw new Error('康复方案响应异常');
    return data;
  }, [id]);
  const { data: selectedPlan, loading, error, reload } = useAsyncResource(load, validId);

  const [deleteDialogOpen, setDeleteDialogOpen] = React.useState(false);
  const [showRecommendations, setShowRecommendations] = React.useState(false);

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

  const handleDeleteConfirm = () => {
    if (id) {
      setDeleteError(null);
      dispatch(deleteRehabPlan(id))
        .unwrap()
        .then(() => {
          navigate(returnTo);
        })
        .catch((err) => {
          setDeleteError(apiErrorMessage(err, '删除康复计划失败，请重试。'));
        });
    }
    setDeleteDialogOpen(false);
  };

  const handleAddExercisesClick = () => {
    setShowRecommendations(true);
  };

  const handleRecommendationsClose = () => {
    setShowRecommendations(false);
    reload();
  };

  const formatDate = (dateString: string | undefined) => {
    return formatAppDate(dateString, 'dayEn', { empty: 'N/A', invalid: 'Invalid date' });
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
          onClick={() => navigate(returnTo)}
          sx={{ mb: 2 }}
        >
          {uiLabel("返回康复计划列表")}{' '}</Button>

        <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <Typography variant="h4" component="h1" gutterBottom>
            {selectedPlan.name}
          </Typography>
          <Box>
            <IconButton
              color="primary"
              aria-label={uiLabel("编辑康复计划")}
              onClick={() => navigate(`/app/rehab-plans/edit/${id}`, {state:{returnTo}})}
              sx={{ mr: 1 }}
            >
              <EditIcon />
            </IconButton>
            <IconButton color="error" aria-label={uiLabel("删除康复计划")} onClick={handleDeleteClick}>
              <DeleteIcon />
            </IconButton>
          </Box>
        </Box>
        {deleteError && <Alert severity="error" sx={{ mb: 2 }}>{deleteError}</Alert>}

        <Chip
          label={selectedPlan.status === 'active' ? uiLabel("进行中") : uiLabel("已完成")}
          color={selectedPlan.status === 'active' ? 'success' : 'default'}
          size="small"
        />
        <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
          {uiLabel("创建时间:")}{' '}{formatDate(selectedPlan.createdAt)}
        </Typography>
      </Box>

      <Alert severity="info" sx={{ my: 2 }} action={<Button color="inherit" component={Link} to="/app/rehab-plans">{uiLabel("打开新版方案工作台")}</Button>}>
        {uiLabel("旧方案不再由医护人员登记训练完成。患者执行情况只记录在新版已发布方案的患者自述中。")}
      </Alert>
      <Box sx={{ pt: 2 }}>
        <Grid container spacing={3}>
          <Grid item xs={12} md={4}>
            <Card sx={{ mb: 3, borderRadius: 2 }}>
              <CardContent>
                <Typography variant="h6" component="h2" gutterBottom>
                  {uiLabel("计划详情")}{' '}</Typography>
                <Divider sx={{ mb: 2 }} />

                <Typography variant="body1" paragraph>
                  {selectedPlan.description || '暂无描述信息。'}
                </Typography>

              </CardContent>
            </Card>

            <Button
              variant="contained"
              color="primary"
              startIcon={<AddIcon />}
              fullWidth
              onClick={handleAddExercisesClick}
              sx={{ mb: 3 }}
            >
              {uiLabel("添加训练")}{' '}</Button>
          </Grid>

          <Grid item xs={12} md={8}>
            <Paper sx={{ p: 2, borderRadius: 2 }}>
              <Box sx={{ display: 'flex', alignItems: 'center', mb: 2 }}>
                <FitnessCenterIcon color="primary" sx={{ mr: 1 }} />
                <Typography variant="h6" component="h2">
                  {uiLabel("训练内容")}{' '}</Typography>
              </Box>
              <Divider sx={{ mb: 2 }} />

              {exercises.length === 0 ? (
                <Box sx={{ py: 4, textAlign: 'center' }}>
                  <Typography variant="body1" color="text.secondary">
                    {uiLabel("该计划暂无训练内容。")}{' '}</Typography>
                  <Button
                    variant="outlined"
                    color="primary"
                    startIcon={<AddIcon />}
                    onClick={handleAddExercisesClick}
                    sx={{ mt: 2 }}
                  >
                    {uiLabel("添加训练")}{' '}</Button>
                </Box>
              ) : (
                <Box>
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
        onClose={handleDeleteCancel}
      >
        <DialogTitle>{uiLabel("删除康复计划")}</DialogTitle>
        <DialogContent>
          <DialogContentText>
            {uiLabel("确定要删除\"")}{selectedPlan.name}{uiLabel("\"康复计划吗？此操作无法撤销。")}
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button onClick={handleDeleteCancel}>{uiLabel("取消")}</Button>
          <Button onClick={handleDeleteConfirm} color="error" autoFocus>
            {uiLabel("删除")}{' '}</Button>
        </DialogActions>
      </Dialog>

      {/* 训练推荐对话框 */}
      <Dialog
        open={showRecommendations}
        onClose={handleRecommendationsClose}
        fullWidth
        maxWidth="md"
      >
        <DialogTitle>
          {uiLabel("添加训练到计划")}{' '}</DialogTitle>
        <DialogContent dividers>
          <ExerciseRecommendation planId={id} onClose={handleRecommendationsClose} />
        </DialogContent>
        <DialogActions>
          <Button onClick={handleRecommendationsClose}>{uiLabel("完成")}</Button>
        </DialogActions>
      </Dialog>
    </Container>
  );
};

export default RehabPlanDetail;
