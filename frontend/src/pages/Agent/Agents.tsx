import WorkspaceHeading from '../../components/common/WorkspaceHeading';
import { useInterface } from '../../interface/InterfaceProvider';
import React from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { Link } from 'react-router-dom';
import { Alert, Box, Button, Container, Grid, Paper, Typography } from '@mui/material';
import { Add as AddIcon, AutoAwesomeOutlined, ArrowForwardOutlined, TuneOutlined } from '@mui/icons-material';
import { createSelector } from 'reselect';

import { RootState, AppDispatch } from '../../store';
import { fetchAgents } from '../../store/slices/agentSlice';

// 创建记忆化选择器
const selectAgents = createSelector(
  [(state: RootState) => state.agents?.agents || []],
  (agents) => [...agents].sort((a, b) => Number(!!b.builtin) - Number(!!a.builtin))
);

const Agents = () => {
  const { label: uiLabel, text } = useInterface();
  const dispatch = useDispatch<AppDispatch>();
  
  // 使用记忆化选择器
  const agents = useSelector(selectAgents);
  const { loading, error } = useSelector((state: RootState) => state.agents);
  
  React.useEffect(() => {
    // 加载代理列表
    dispatch(fetchAgents());
  }, [dispatch]);

  return (
    <Container maxWidth="lg" sx={{ mt: 4, mb: 4 }}>
      <WorkspaceHeading title={uiLabel("智能助手")}>
        <Button
          variant="contained"
          color="primary"
          startIcon={<AddIcon />}
          component={Link}
          to="/app/agents/new"
        >
          {uiLabel("新建助手")}
        </Button>
      </WorkspaceHeading>

      {error ? <Alert severity="warning" action={<Button onClick={() => dispatch(fetchAgents())}>
        {text('重试','Retry')}</Button>}>{text('助手目录加载失败','Could not load the catalog')}</Alert>
        : loading ? <Typography role="status">{text('正在加载助手…','Loading assistants…')}</Typography>
        : agents.length === 0 ? (
        <Paper sx={{ p: 4, textAlign: 'center' }}>
          <Typography variant="body1">
            {uiLabel('暂无智能助手')}
          </Typography>
        </Paper>
      ) : (
        <Grid container spacing={2}>
          {agents.map((agent: any, index: number) => (
            <Grid item xs={12} sm={6} lg={4} key={agent._id || `agent-${index}`}>
              <Paper sx={{ p: { xs: 2, sm: 3 }, gap: 1, height: '100%', display: 'flex', flexDirection: 'column', overflowWrap: 'anywhere' }}>
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, alignSelf:'flex-start', borderRadius:'var(--radius-control)', px:1, py:.75, bgcolor:agent.builtin ? 'var(--rehab-mist-soft)' : 'action.selected', color:agent.builtin ? 'var(--rehab-mist)' : 'primary.main' }}>
                  {agent.builtin ? <AutoAwesomeOutlined /> : <TuneOutlined />}
                  <Typography variant="caption" fontWeight={600}>{agent.builtin ? text('内置助手','Built-in') : text('自建助手','Custom')}</Typography>
                </Box>
                <Typography variant="h6" component="h2">{agent.name}</Typography>
                <Typography variant="body2" color="text.secondary">
                  {agent.description}
                </Typography>
                <Box mt="auto" pt={1}>
                  <Button 
                    component={Link} 
                    to={`/app/agents/${agent._id}`}
                    variant="text" data-navigation endIcon={<ArrowForwardOutlined />} sx={{ minHeight: 44 }}
                  >
                    {text("进入对话","Open chat")}{' '}</Button>
                </Box>
              </Paper>
            </Grid>
          ))}
        </Grid>
      )}
    </Container>
  );
};

export default Agents; 