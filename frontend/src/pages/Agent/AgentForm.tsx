import WorkspaceHeading from '../../components/common/WorkspaceHeading';
import { useFormExit } from '../../hooks/useFormExit';
import { useDraftExitGuard } from '../../components/Layout/DraftExitGuard';
import { useInterface } from '../../interface/InterfaceProvider';
import httpClient from '../../services/httpClient';
import React from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { usePageBack } from '../../components/Layout/useWorkspaceHistory';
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
  CircularProgress,
  Snackbar,
  Alert,
  Tooltip,
  Accordion,
  AccordionSummary,
  AccordionDetails,
  SelectChangeEvent,
} from '@mui/material';
import { 
  ArrowBack as ArrowBackIcon, 
  Save as SaveIcon,
  ExpandMore as ExpandMoreIcon,
  AutoFixHigh as AutoFixHighIcon
} from '@mui/icons-material';

// 导入store类型和action
import { RootState, AppDispatch } from '../../store';
import { fetchAgentById, createAgent, updateAgent } from '../../store/slices/agentSlice';


// 助手类型选项
const AGENT_TYPES = [
  { value: 'conversation', label: '对话助手' },
  { value: 'rehabilitation', label: '康复指导助手' },
  { value: 'assessment', label: '评估助手' },
  { value: 'education', label: '健康教育助手' },
];

// 模型选项
const MODEL_OPTIONS = [
  { value: 'gpt-4-turbo', label: 'GPT-4 Turbo' },
  { value: 'gpt-3.5-turbo', label: 'GPT-3.5 Turbo' },
  { value: 'deepseek-v3-241226', label: 'DeepSeek V3' },
  { value: 'claude-3', label: 'Claude 3' },
];

const AgentForm = () => {
  const { id } = useParams<{ id: string }>();
  const account = useSelector((state: RootState) => state.auth.user?.id);
  return <AgentEditor key={JSON.stringify([account, id])} id={id} />;
};

const AgentEditor = ({ id }: { id?: string }) => {
  const { label: uiLabel, text } = useInterface();
  const navigate = useNavigate();
  const { back, returnTo } = usePageBack();
  const dispatch = useDispatch<AppDispatch>();
  const isEditMode = !!id;
  const { loading, error } = useSelector((state: RootState) => state.agents);
  const [ready, setReady] = React.useState(!id);
  const [loadError, setLoadError] = React.useState(false);

  // 表单状态
  const [formData, setFormData] = React.useState({
    name: '',
    description: '',
    type: 'conversation',
    model: 'deepseek-v3-241226',
    system_prompt: '你是一个医疗康复助手，可以帮助患者回答康复相关的问题。',
    parameters: {},
  });
  
  // 参数配置字符串（JSON格式）
  const [parametersJson, setParametersJson] = React.useState('{}');
  const [jsonError, setJsonError] = React.useState('');
  const [advancedOpen, setAdvancedOpen] = React.useState(false);
  const showParameterError = () => {
    setAdvancedOpen(true);
    requestAnimationFrame(() => document.getElementById('parameters')?.focus());
  };
  
  // 添加状态用于控制AI生成参数的加载状态和错误消息
  const [generatingParameters, setGeneratingParameters] = React.useState(false);
  const [snackbarOpen, setSnackbarOpen] = React.useState(false);
  const [snackbarMessage, setSnackbarMessage] = React.useState('');
  const [snackbarSeverity, setSnackbarSeverity] = React.useState<'success' | 'error'>('success');
  
  const snapshot = JSON.stringify([formData, parametersJson]);
  const baseline = React.useRef(snapshot);
  const dirty = ready && snapshot !== baseline.current;
  const [saving, setSaving] = React.useState(false);
  const exit = useFormExit(dirty, saving, () => {});
  useDraftExitGuard(dirty || saving, exit.requestChange);

  React.useEffect(() => {
    if (!id) return;
    if (id === 'undefined') { navigate('/app/agents'); return; }
    let active = true;
    dispatch(fetchAgentById(id)).then(result => {
      if (!active) return;
      if (!fetchAgentById.fulfilled.match(result) || result.payload?._id !== id) {
        setLoadError(true);
        return;
      }
      const agent = result.payload;
      const draft = {
        name: agent.name || '',
        description: agent.description || '',
        type: agent.type || 'conversation',
        model: agent.model || 'deepseek-v3-241226',
        system_prompt: agent.system_prompt || '你是一个医疗康复助手，可以帮助患者回答康复相关的问题。',
        parameters: agent.parameters || {},
      };
      const json = JSON.stringify(draft.parameters, null, 2);
      baseline.current = JSON.stringify([draft, json]);
      setFormData(draft);
      setParametersJson(json);
      setReady(true);
    });
    return () => { active = false; };
  }, [dispatch, id, navigate]);

  const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement> | SelectChangeEvent<string>) => {
    const { name, value } = e.target;
    setFormData(prev => ({
      ...prev,
      [name as string]: value,
    }));
  };
  
  const handleParametersChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setParametersJson(e.target.value);
    
    // 验证JSON格式
    try {
      JSON.parse(e.target.value);
      setJsonError('');
    } catch (err) {
      setJsonError('参数格式无效，请输入有效的JSON');
    }
  };
  
  // 处理AI生成参数
  const handleGenerateParameters = async () => {
    try {
      setGeneratingParameters(true);
      
      // 准备请求数据
      const requestData = {
        type: formData.type,
        model: formData.model,
        system_prompt: formData.system_prompt
      };
      
      // 调用API生成参数
      const response = await httpClient.post(
        `/agents/generate-parameters`,
        requestData
      );
      
      // 更新参数JSON
      if (response.data && response.data.parameters) {
        const generatedParams = JSON.stringify(response.data.parameters, null, 2);
        setParametersJson(generatedParams);
        setJsonError('');
        
        // 显示成功消息
        setSnackbarMessage('参数配置已成功生成！');
        setSnackbarSeverity('success');
        setSnackbarOpen(true);
      } else {
        throw new Error('生成的参数无效');
      }
    } catch (error) {
      console.error('生成参数时出错:', error);
      setSnackbarMessage('生成参数失败，请重试');
      setSnackbarSeverity('error');
      setSnackbarOpen(true);
    } finally {
      setGeneratingParameters(false);
    }
  };
  
  // 处理Snackbar关闭
  const handleSnackbarClose = () => {
    setSnackbarOpen(false);
  };
  
  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    
    if (!formData.name.trim()) {
      document.getElementById('name')?.focus();
      setSnackbarSeverity('error');
      setSnackbarMessage('请输入助手名称');
      setSnackbarOpen(true);
      return;
    }
    if (!formData.system_prompt.trim()) {
      document.getElementById('system_prompt')?.focus();
      setSnackbarSeverity('error');
      setSnackbarMessage('请输入系统提示词');
      setSnackbarOpen(true);
      return;
    }
    if (jsonError) {
      showParameterError();
      return; // 不提交表单如果JSON有错误
    }
    
    // 解析参数JSON
    let parameters = {};
    try {
      parameters = JSON.parse(parametersJson);
    } catch (err) {
      setJsonError('参数格式无效，请输入有效的JSON');
      showParameterError();
      return;
    }
    
    const agentData = {
      ...formData,
      parameters,
    };
    
    if (!ready || saving || generatingParameters) return;
    setSaving(true);
    const pending = id ? dispatch(updateAgent({ id, agentData })) : dispatch(createAgent(agentData));
    pending.then(result => {
      setSaving(false);
      if (result.meta.requestStatus === 'fulfilled') {
        exit.markSaved();
        returnTo(id ? `/app/agents/${id}` : '/app/agents');
      }
    });
  };

  // 渲染组件
  return (
    <Container maxWidth={false} sx={{ ml: 0, width: 'min(100%, 52rem)', mt: 4, mb: 4 }}>
      <Box display="flex" alignItems="center" flexWrap="wrap" gap={1} mb={4}>
        <Button
          startIcon={<ArrowBackIcon />}
          onClick={() => back('/app/agents')}
          sx={{ mr: 2 }}
        >
          {uiLabel("返回")}{' '}</Button>
        <WorkspaceHeading mb={0} title={isEditMode ? '编辑助手' : '创建助手'} />
      </Box>
      
      {exit.prompt}
      {loadError ? <Alert severity="error">{error || uiLabel('助手信息读取失败，请刷新重试。')}</Alert> : !ready ? (
        <Box display="flex" justifyContent="center" my={4}>
          <CircularProgress />
        </Box>
      ) : (
        <Paper variant="outlined" sx={{ p: { xs: 2, sm: 3 } }}>
          {error && (
            <Typography color="error" sx={{ mb: 2 }}>
              {error}
            </Typography>
          )}
          
          <Snackbar 
            open={snackbarOpen} 
            autoHideDuration={6000} 
            onClose={handleSnackbarClose}
            anchorOrigin={{ vertical: 'top', horizontal: 'center' }}
          >
            <Alert onClose={handleSnackbarClose} severity={snackbarSeverity}>
              {snackbarMessage}
            </Alert>
          </Snackbar>
          
          <Box component="form" onSubmit={handleSubmit} noValidate>
            <Grid container spacing={3}>
              <Grid item xs={12}>
                <TextField
                  required
                  fullWidth
                  id="name"
                  name="name"
                  label={uiLabel("助手名称")}
                  value={formData.name}
                  onChange={handleChange}
                  disabled={loading}
                />
              </Grid>
              
              <Grid item xs={12}>
                <TextField
                  fullWidth
                  id="description"
                  name="description"
                  label={uiLabel("描述")}
                  multiline
                  rows={3}
                  value={formData.description}
                  onChange={handleChange}
                  disabled={loading}
                />
              </Grid>
              
              <Grid item xs={12} md={6}>
                <FormControl fullWidth disabled={loading}>
                  <InputLabel id="type-label">{uiLabel("助手类型")}</InputLabel>
                  <Select
                    labelId="type-label"
                    id="type"
                    name="type"
                    value={formData.type}
                    label={uiLabel("助手类型")}
                    onChange={handleChange}
                  >
                    {AGENT_TYPES.map((type) => (
                      <MenuItem key={type.value} value={type.value}>
                        {type.label}
                      </MenuItem>
                    ))}
                  </Select>
                </FormControl>
              </Grid>
              
              <Grid item xs={12} md={6}>
                <FormControl fullWidth disabled={loading} required>
                  <InputLabel id="model-label">{uiLabel("模型")}</InputLabel>
                  <Select
                    labelId="model-label"
                    id="model"
                    name="model"
                    value={formData.model}
                    label={uiLabel("模型")}
                    onChange={handleChange}
                  >
                    {MODEL_OPTIONS.map((model) => (
                      <MenuItem key={model.value} value={model.value}>
                        {model.label}
                      </MenuItem>
                    ))}
                  </Select>
                </FormControl>
              </Grid>
              
              <Grid item xs={12}>
                <TextField
                  required
                  fullWidth
                  id="system_prompt"
                  name="system_prompt"
                  label={uiLabel("系统提示词")}
                  multiline
                  rows={3}
                  value={formData.system_prompt}
                  onChange={handleChange}
                  disabled={loading}
                  helperText={uiLabel("定义助手的行为、角色和能力范围")}
                />
              </Grid>
              
              <Grid item xs={12}>
                <Accordion expanded={advancedOpen} onChange={(_, expanded) => setAdvancedOpen(expanded)} disableGutters>
                  <AccordionSummary expandIcon={<ExpandMoreIcon />} aria-controls="agent-advanced-content" id="agent-advanced-heading">
                    <Typography>{text('高级参数', 'Advanced parameters')}{jsonError && <Typography component="span" color="error"> — {text('参数格式需要修正', 'Parameters need correction')}</Typography>}</Typography>
                  </AccordionSummary>
                  <AccordionDetails>
                <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1, alignItems: 'flex-start' }}>
                  <TextField
                    fullWidth
                    id="parameters"
                    name="parameters"
                    label={uiLabel("参数配置（JSON格式）")}
                    multiline
                    rows={8}
                    value={parametersJson}
                    onChange={handleParametersChange}
                    error={!!jsonError}
                    helperText={jsonError}
                    disabled={loading || generatingParameters}
                    sx={{ fontFamily: 'monospace' }}
                  />
                  <Tooltip title={uiLabel("使用AI自动生成最佳参数配置")}>
                    <Button
                      variant="outlined"
                      onClick={handleGenerateParameters}
                      disabled={loading || generatingParameters}
                      startIcon={generatingParameters ? <CircularProgress size={20} /> : <AutoFixHighIcon />}
                      sx={{ flexShrink:0, minWidth:'120px', minHeight:48 }}
                    >
                      {generatingParameters ? text('生成中...', 'Generating...') : text('AI生成参数', 'Generate parameters with AI')}
                    </Button>
                  </Tooltip>
                </Box>
                  </AccordionDetails>
                </Accordion>
              </Grid>
              
              <Grid item xs={12} sx={{ mt: 2 }}>
                <Box display="flex" justifyContent="flex-end">
                  <Button
                    variant="contained"
                    color="primary"
                    type="submit"
                    disabled={loading || saving || generatingParameters}
                    startIcon={<SaveIcon />}
                  >
                    {loading ? (
                      <>
                        <CircularProgress size={24} sx={{ mr: 1 }} />
                        {uiLabel("保存中...")}
                      </>
                    ) : (
                      isEditMode ? '保存修改' : '创建助手'
                    )}
                  </Button>
                </Box>
              </Grid>
            </Grid>
          </Box>
        </Paper>
      )}
    </Container>
  );
};

export default AgentForm;
