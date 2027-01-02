import WorkspaceHeading from '../../components/common/WorkspaceHeading';
import SectionDisclosure from '../../components/common/SectionDisclosure';
import { useDecision } from '../../hooks/useDecision';
import { useInterface } from '../../interface/InterfaceProvider';
import { formatAppDate } from '../../utils/dateTime';
import React from 'react';
import { useParams, useNavigate, useLocation, Link } from 'react-router-dom';
import { usePageBack } from '../../components/Layout/useWorkspaceHistory';
import { useDispatch, useSelector } from 'react-redux';
import {
  Alert,
  Box,
  Button,
  Menu,
  MenuItem,
  Container,
  Paper,
  Stack,
  Typography,

  CircularProgress,
  Divider,
  List,
  ListItem,
  ListItemText,
} from '@mui/material';
import { 
  ArrowBack as ArrowBackIcon, 
  Edit as EditIcon,
  Delete as DeleteIcon,

} from '@mui/icons-material';

import ClinicalConversation from '../../components/Agent/ClinicalConversation';
import { useAsyncResource } from '../../hooks/useAsyncResource';
import http from '../../services/httpClient';

// 导入store类型
import { RootState, AppDispatch } from '../../store';
import { deleteAgent, Agent } from '../../store/slices/agentSlice';

const AgentDetail = () => {
  const { label: uiLabel, text } = useInterface();
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { back, returnTo } = usePageBack();
  const dispatch = useDispatch<AppDispatch>();
  
  const actor = useSelector((state: RootState) => state.auth.user);
  const fromTasks = useLocation().state?.fromTasks === true;
  const queue = id === 'builtin-followup' ? 'followups' : id === 'builtin-training' ? 'training' : null;
  const taskPath = fromTasks && queue && (actor?.role === 'doctor' || actor?.role === 'health_manager')
    ? (actor.role === 'doctor' ? '/app/doctor' : '/app/health-manager') + '/tasks?queue=' + queue : null;
  const scope = JSON.stringify([actor?.id, actor?.role, id]);
  const load = React.useCallback(async (signal: AbortSignal) => {
    const { data } = await http.get<Agent>('/agents/' + id, { signal });
    if (data._id !== id) throw Error();
    return data;
  }, [id, scope]);
  const { data: selectedAgent, loading, error, reload } = useAsyncResource(load);
  const { ask, prompt } = useDecision(id);
  const [deleteError, setDeleteError] = React.useState<string | null>(null);
  const [managementAnchor, setManagementAnchor] = React.useState<HTMLElement | null>(null);

  const handleDelete = async () => {
    if (id && await ask('remove', '确定要删除这个助手吗？')) {
      setDeleteError(null);
      dispatch(deleteAgent(id))
        .unwrap()
        .then(() => {
          navigate('/app/agents');
        })
        .catch((err) => {
          setDeleteError(typeof err === 'string' ? err : err?.message || '删除助手失败，请重试。');
        });
    }
  };
  
  if (loading && !selectedAgent) {
    return (
      <Container maxWidth="lg" sx={{ mt: 4, mb: 4 }}>
        <Box display="flex" justifyContent="center" alignItems="center" minHeight="50vh">
          <CircularProgress />
        </Box>
      </Container>
    );
  }
  
  if (error && !selectedAgent) {
    return (
      <Container maxWidth="lg" sx={{ mt: 4, mb: 4 }}>
        <Paper sx={{ p: 4, textAlign: 'center' }}>
          <Typography color="error">{text('未能加载助手','Could not load assistant')}</Typography>
          <Stack direction="row" justifyContent="center" flexWrap="wrap" gap={1} mt={2}>
            <Button onClick={reload}>{text('重试','Retry')}</Button>
            <Button variant="contained" onClick={() => navigate('/app/agents')}>
              {uiLabel("返回助手列表")}
            </Button>
          </Stack>
        </Paper>
      </Container>
    );
  }
  
  if (!selectedAgent) {
    return (
      <Container maxWidth="lg" sx={{ mt: 4, mb: 4 }}>
        <Paper sx={{ p: 4, textAlign: 'center' }}>
          <Typography>{uiLabel("未找到助手信息")}</Typography>
          <Button 
            variant="contained" 
            onClick={() => navigate('/app/agents')} 
            sx={{ mt: 2 }}
          >
            {uiLabel("返回助手列表")}{' '}</Button>
        </Paper>
      </Container>
    );
  }
  
  return (
    <Container maxWidth={false} disableGutters>
      {prompt}
      <WorkspaceHeading title={selectedAgent.name}>
        <Button
          startIcon={<ArrowBackIcon />}
          onClick={() => taskPath ? returnTo(taskPath) : back('/app/agents')}
          sx={{ flexShrink: 0 }}
        >
          {taskPath ? text("返回任务", "Back to tasks") : uiLabel("返回")}{' '}</Button>
        {!selectedAgent.builtin && <>
          <Button variant="outlined" aria-haspopup="menu" aria-expanded={Boolean(managementAnchor)}
            aria-controls={managementAnchor ? 'agent-management-menu' : undefined}
            onClick={event => setManagementAnchor(event.currentTarget)}>
            {text('管理助手', 'Manage assistant')}
          </Button>
          <Menu id="agent-management-menu" anchorEl={managementAnchor} open={Boolean(managementAnchor)}
            onClose={() => setManagementAnchor(null)}>
            <MenuItem component={Link} to={`/app/agents/edit/${selectedAgent._id}`} onClick={() => setManagementAnchor(null)}>
              <EditIcon fontSize="small" sx={{ mr: 1 }} />{uiLabel('编辑')}
            </MenuItem>
            <MenuItem onClick={() => { setManagementAnchor(null); void handleDelete(); }} sx={{ color: 'error.main' }}>
              <DeleteIcon fontSize="small" sx={{ mr: 1 }} />{uiLabel('删除')}
            </MenuItem>
          </Menu>
        </>}
      </WorkspaceHeading>
      {deleteError && <Alert severity="error" sx={{ mb: 2 }}>{deleteError}</Alert>}
      
      <Paper elevation={0} sx={{ p: { xs: 1.5, sm: 2, md: 3 }, bgcolor: 'var(--rehab-surface-lowest)', boxShadow: '0 1px 2px color-mix(in srgb, var(--rehab-ink) 4%, transparent), 0 4px 14px color-mix(in srgb, var(--rehab-ink) 3%, transparent)', borderRadius: 'var(--radius-panel)' }}>
        <ClinicalConversation key={scope} id={selectedAgent._id} task={selectedAgent.builtin ? selectedAgent.description : undefined} />
      </Paper>
      <Box key={scope} sx={{ overflowWrap: 'anywhere', mt: 2 }}>
        <SectionDisclosure title={uiLabel('助手信息')}>
          <Stack spacing={1}>
            
            <Typography variant="body1" gutterBottom>
              <strong>{uiLabel("类型：")}</strong> {selectedAgent.builtin ? text('内置助手','Built-in') : selectedAgent.type || text('自建助手','Custom')}
            </Typography>
            
            <Typography variant="body1" gutterBottom>
              <strong>{uiLabel("描述：")}</strong> {selectedAgent.description}
            </Typography>
            
            {!selectedAgent.builtin && <>
            <Typography variant="body1" gutterBottom>
              <strong>{uiLabel("创建时间：")}</strong> {formatAppDate(selectedAgent.created_at, 'locale', { invalid: 'Invalid Date' })}
            </Typography>
            
            <Typography variant="body1" gutterBottom>
              <strong>{uiLabel("更新时间：")}</strong> {formatAppDate(selectedAgent.updated_at, 'locale', { invalid: 'Invalid Date' })}
            </Typography>
            </>}
          </Stack>
          
          {selectedAgent.parameters && Object.keys(selectedAgent.parameters).length > 0 && (
            <Paper variant="outlined" sx={{ p: 2, mt: 2 }}>
              <Typography variant="subtitle1" fontWeight={600} gutterBottom>{uiLabel("参数配置")}</Typography>
              <Divider sx={{ mb: 1 }} />
              
              <List dense>
                {Object.entries(selectedAgent.parameters).map(([key, value]) => (
                  <ListItem key={key} sx={{ py: 0.5 }}>
                    <ListItemText 
                      primary={<strong>{key}</strong>} 
                      secondary={typeof value === 'object' ? JSON.stringify(value) : String(value)} 
                    />
                  </ListItem>
                ))}
              </List>
            </Paper>
          )}
        </SectionDisclosure>
      </Box>
    </Container>
  );
};

export default AgentDetail;
