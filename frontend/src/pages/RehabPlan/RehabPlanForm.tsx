import { useInterface } from '../../interface/InterfaceProvider';
import React, { useState, useEffect } from 'react';
import { Navigate, useLocation, useNavigate, useParams } from 'react-router-dom';
import { useDispatch, useSelector } from 'react-redux';
import {
  Box,
  Button,
  Container,
  Grid,
  Paper,
  TextField,
  Typography,
  MenuItem,
  FormControl,
  InputLabel,
  Select,
  Alert,
  SelectChangeEvent,
} from '@mui/material';
import {
  ArrowBack as ArrowBackIcon,
  Save as SaveIcon,
} from '@mui/icons-material';
import type { AppDispatch, RootState } from '../../store';
import {
  createRehabPlan,
  updateRehabPlan,
  fetchRehabPlanById
} from '../../store/slices/rehabSlice';
import { RehabPlan } from '../../types/rehab';


const RehabPlanForm: React.FC = () => {
  const { label: uiLabel } = useInterface();
  const navigate = useNavigate();
  const { search, state } = useLocation();
  const role = useSelector((state: RootState) => state.auth.user?.role);
  const clinician = role === 'doctor' || role === 'health_manager';
  const dispatch = useDispatch<AppDispatch>();
  const { id } = useParams<{ id: string }>();
  
  const isEditMode = !!id;
  
  const [error, setError] = useState<string | null>(null);
  const [loadedPlan, setLoadedPlan] = useState<{ id: string; patientId: string } | null>(null);

  // 手动创建计划模式表单状态
  const [formData, setFormData] = useState({
    title: '',
    description: '',
    patientName: '',
    condition: '',
    duration: '30', // Default duration in days
    status: 'active',
  });
  
  // 手动模式表单变更处理
  const handleFormChange = (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement> | SelectChangeEvent<string>) => {
    const { name, value } = e.target;
    setFormData(prev => ({
      ...prev,
      [name as string]: value,
    }));
  };
  
  // 手动创建计划提交
  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const durationDays = parseInt(formData.duration, 10);
    if (!formData.title.trim() || !formData.patientName.trim() || !formData.condition.trim()) {
      setError('请填写计划标题、患者姓名和康复适应症。');
      return;
    }
    if (!Number.isFinite(durationDays) || durationDays <= 0) {
      setError('请输入有效的计划天数（大于 0）。');
      return;
    }
    setError(null);
    
    // 转换为后端使用的字段名(snake_case)
    const planData: Partial<RehabPlan> = {
      name: formData.title.trim(),
      description: formData.description,
      patient_name: formData.patientName.trim(),
      condition: formData.condition.trim(),
      duration_days: durationDays,
      status: formData.status as RehabPlan['status'],
    };
    
    if (isEditMode) {
      // 更新现有计划
      dispatch(updateRehabPlan({ id: id!, planData }))
        .unwrap()
        .then(() => {
          navigate(`/app/rehab-plans/${id}`, {state});
        })
        .catch(err => {
          setError(err.message || '更新康复计划失败');
        });
    } else {
      // 创建新计划
      dispatch(createRehabPlan(planData))
        .unwrap()
        .then((response) => {
          navigate(`/app/rehab-plans/${response._id}`, {state});
        })
        .catch(err => {
          setError(err.message || '创建康复计划失败');
        });
    }
  };
  
  // 编辑模式下加载计划数据
  useEffect(() => {
    let current = true;
    if (isEditMode && id) {
      dispatch(fetchRehabPlanById(id))
        .unwrap()
        .then((plan) => {
          if (!current) return;
          if (plan.patient_id) setLoadedPlan({ id, patientId: plan.patient_id });
          else if (clinician) setError("所选方案没有有效患者归属。");
          setFormData({
            title: plan.name || '',
            description: plan.description || '',
            patientName: plan.patient_name || '',
            condition: plan.condition || '',
            duration: String(plan.duration_days || 30),
            status: plan.status || 'active',
          });
        })
        .catch(err => {
          if (current) setError(err.message || '加载康复计划失败');
        });
    }
    return () => { current = false; };
  }, [dispatch, id, isEditMode, clinician]);

  if (clinician) {
    const params = new URLSearchParams(search);
    if (!isEditMode) {
      params.set('create', '1');
      return <Navigate to={`/app/rehab-plans?${params}`} replace />;
    }
    if (loadedPlan && loadedPlan.id === id) {
      params.set('patientId', loadedPlan.patientId);
      params.set('planId', loadedPlan.id);
      return <Navigate to={`/app/rehab-plans?${params}`} replace />;
    }
    return (
      <Alert
        severity={error ? 'error' : 'info'}
        action={error ? <Button size="small" color="inherit" onClick={() => navigate('/app/rehab-plans')}>{uiLabel('返回')}</Button> : undefined}
      >
        {error || uiLabel('正在读取方案')}
      </Alert>
    );
  }

  return (
    <Container maxWidth="lg" sx={{ mt: 4, mb: 4 }}>
      <Box display="flex" alignItems="center" mb={4}>
        <Button
          startIcon={<ArrowBackIcon />}
          onClick={() => navigate(-1)}
          sx={{ mr: 2 }}
        >
          {uiLabel("返回")}{' '}</Button>
        <Typography variant="h4" component="h1">
          {isEditMode ? '编辑康复计划' : '创建康复计划'}
        </Typography>
      </Box>
      
      {error && (
        <Alert severity="error" sx={{ mb: 3 }}>
          {error}
        </Alert>
      )}
      
      <Paper sx={{ p: 4 }}>
        <Alert severity="info" sx={{ mb: 2 }}>
          {uiLabel("AI 生成与签署发布已移至医护康复计划工作台。")}
        </Alert>
          <Box component="form" onSubmit={handleManualSubmit} noValidate>
            <Grid container spacing={3}>
              <Grid item xs={12}>
                <TextField
                  required
                  fullWidth
                  id="title"
                  name="title"
                  label={uiLabel("标题")}
                  value={formData.title}
                  onChange={handleFormChange}
                />
              </Grid>
              
              <Grid item xs={12}>
                <TextField
                  fullWidth
                  id="description"
                  name="description"
                  label={uiLabel("描述")}
                  multiline
                  rows={4}
                  value={formData.description}
                  onChange={handleFormChange}
                />
              </Grid>
              
              <Grid item xs={12} md={6}>
                <TextField
                  required
                  fullWidth
                  id="patientName"
                  name="patientName"
                  label={uiLabel("患者姓名")}
                  value={formData.patientName}
                  onChange={handleFormChange}
                />
              </Grid>
              
              <Grid item xs={12} md={6}>
                <TextField
                  required
                  fullWidth
                  id="condition"
                  name="condition"
                  label={uiLabel("病症/康复需求")}
                  value={formData.condition}
                  onChange={handleFormChange}
                />
              </Grid>
              
              <Grid item xs={12} md={6}>
                <TextField
                  required
                  fullWidth
                  id="duration"
                  name="duration"
                  label={uiLabel("计划持续时间（天）")}
                  type="number"
                  value={formData.duration}
                  onChange={handleFormChange}
                  inputProps={{ min: 1 }}
                />
              </Grid>
              
              <Grid item xs={12} md={6}>
                <FormControl fullWidth>
                  <InputLabel id="status-label">{uiLabel("状态")}</InputLabel>
                  <Select
                    labelId="status-label"
                    id="status"
                    name="status"
                    value={formData.status}
                    label={uiLabel("状态")}
                    onChange={handleFormChange}
                  >
                    <MenuItem value="active">{uiLabel("活跃")}</MenuItem>
                    <MenuItem value="completed">{uiLabel("已完成")}</MenuItem>
                    <MenuItem value="paused">{uiLabel("已暂停")}</MenuItem>
                  </Select>
                </FormControl>
              </Grid>
              
              <Grid item xs={12} sx={{ mt: 2 }}>
                <Box display="flex" justifyContent="flex-end">
                  <Button
                    variant="contained"
                    color="primary"
                    type="submit"
                    startIcon={<SaveIcon />}
                    sx={{ mt: 2 }}
                  >
                    {isEditMode ? '保存修改' : '创建计划'}
                  </Button>
                </Box>
              </Grid>
            </Grid>
          </Box>
      </Paper>
    </Container>
  );
};

export default RehabPlanForm;
