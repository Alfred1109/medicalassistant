import { useDecision } from '../../hooks/useDecision';
import { useInterface } from '../../interface/InterfaceProvider';
import { formatAppDate } from '../../utils/dateTime';
import React, { useEffect } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import { useDispatch, useSelector } from 'react-redux';
import {
  Alert,
  Box,
  Button,
  Container,
  Grid,
  Paper,
  Typography,
  Card,
  CardContent,
  TextField,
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
  Send as SendIcon 
} from '@mui/icons-material';

// 导入markdown渲染组件
import MarkdownRenderer from '../../components/Common/MarkdownRenderer';

// 导入store类型
import { RootState, AppDispatch } from '../../store';
import { fetchAgentById, deleteAgent, queryAgent } from '../../store/slices/agentSlice';

const AgentDetail = () => {
  const { label: uiLabel } = useInterface();
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const dispatch = useDispatch<AppDispatch>();
  
  const { selectedAgent, loading, error, queryResponse } = useSelector((state: RootState) => state.agents);
  
  // 查询输入状态
  const [query, setQuery] = React.useState('');
  
  useEffect(() => {
    if (id && id !== 'undefined') {
      // 获取助手详情
      dispatch(fetchAgentById(id));
    } else {
      // 如果ID无效，重定向到助手列表页面
      navigate('/app/agents');
    }
  }, [dispatch, id, navigate]);
  
  const { ask, prompt } = useDecision(id);
  const [deleteError, setDeleteError] = React.useState<string | null>(null);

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
  
  const handleSubmitQuery = (e: React.FormEvent) => {
    e.preventDefault();
    if (id && query.trim()) {
      dispatch(queryAgent({ id, query }));
      setQuery('');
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
          <Typography color="error">{error}</Typography>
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
    <Container maxWidth="lg" sx={{ mt: 4, mb: 4 }}>
      {prompt}
      <Box display="flex" alignItems="center" mb={4}>
        <Button
          startIcon={<ArrowBackIcon />}
          onClick={() => navigate('/app/agents')}
          sx={{ mr: 2 }}
        >
          {uiLabel("返回")}{' '}</Button>
        <Typography variant="h4" component="h1" sx={{ flexGrow: 1 }}>
          {selectedAgent.name}
        </Typography>
        <Button
          variant="outlined"
          color="primary"
          startIcon={<EditIcon />}
          component={Link}
          to={`/app/agents/edit/${selectedAgent._id}`}
          sx={{ mr: 1 }}
        >
          {uiLabel("编辑")}{' '}</Button>
        <Button
          variant="outlined"
          color="error"
          startIcon={<DeleteIcon />}
          onClick={handleDelete}
        >
          {uiLabel("删除")}{' '}</Button>
      </Box>
      {deleteError && <Alert severity="error" sx={{ mb: 2 }}>{deleteError}</Alert>}
      
      <Grid container spacing={3}>
        <Grid item xs={12} md={6}>
          <Paper sx={{ p: 3, mb: 3 }}>
            <Typography variant="h6" gutterBottom>{uiLabel("助手信息")}</Typography>
            <Divider sx={{ mb: 2 }} />
            
            <Typography variant="body1" gutterBottom>
              <strong>{uiLabel("类型：")}</strong> {selectedAgent.type}
            </Typography>
            
            <Typography variant="body1" gutterBottom>
              <strong>{uiLabel("描述：")}</strong> {selectedAgent.description}
            </Typography>
            
            <Typography variant="body1" gutterBottom>
              <strong>{uiLabel("创建时间：")}</strong> {formatAppDate(selectedAgent.created_at, 'locale', { invalid: 'Invalid Date' })}
            </Typography>
            
            <Typography variant="body1" gutterBottom>
              <strong>{uiLabel("更新时间：")}</strong> {formatAppDate(selectedAgent.updated_at, 'locale', { invalid: 'Invalid Date' })}
            </Typography>
          </Paper>
          
          {selectedAgent.parameters && Object.keys(selectedAgent.parameters).length > 0 && (
            <Paper sx={{ p: 3 }}>
              <Typography variant="h6" gutterBottom>{uiLabel("参数配置")}</Typography>
              <Divider sx={{ mb: 2 }} />
              
              <List>
                {Object.entries(selectedAgent.parameters).map(([key, value]) => (
                  <ListItem key={key} sx={{ py: 1 }}>
                    <ListItemText 
                      primary={<strong>{key}</strong>} 
                      secondary={typeof value === 'object' ? JSON.stringify(value) : String(value)} 
                    />
                  </ListItem>
                ))}
              </List>
            </Paper>
          )}
        </Grid>
        
        <Grid item xs={12} md={6}>
          <Paper sx={{ p: 3 }}>
            <Typography variant="h6" gutterBottom>{uiLabel("与助手对话")}</Typography>
            <Divider sx={{ mb: 2 }} />
            
            <Box 
              component="form" 
              onSubmit={handleSubmitQuery}
              sx={{ 
                display: 'flex',
                mb: 2
              }}
            >
              <TextField
                fullWidth
                variant="outlined"
                placeholder={uiLabel("输入您的问题...")}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                disabled={loading}
                sx={{ mr: 1 }}
              />
              <Button
                type="submit"
                variant="contained"
                color="primary"
                disabled={loading || !query.trim()}
                startIcon={<SendIcon />}
              >
                {uiLabel("发送")}
              </Button>
            </Box>
            
            {loading && (
              <Box display="flex" justifyContent="center" my={2}>
                <CircularProgress size={24} />
              </Box>
            )}
            
            {error && (
              <Typography color="error" sx={{ my: 2 }}>
                {error}
              </Typography>
            )}
            
            {queryResponse && (
              <Card variant="outlined" sx={{ mt: 2 }}>
                <CardContent>
                  <MarkdownRenderer content={queryResponse} />
                </CardContent>
              </Card>
            )}
          </Paper>
        </Grid>
      </Grid>
    </Container>
  );
};

export default AgentDetail; 