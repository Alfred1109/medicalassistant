import WorkspaceHeading from '../../components/common/WorkspaceHeading';
import { useInterface } from '../../interface/InterfaceProvider';
import React from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { Link } from 'react-router-dom';
import { Alert, Box, Button, Container, Grid, Paper, Typography } from '@mui/material';
import { Add as AddIcon } from '@mui/icons-material';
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
          variant="outlined"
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
            {uiLabel("您目前还没有智能助手。点击\"新建助手\"按钮开始创建。")}
          </Typography>
        </Paper>
      ) : (
        <Grid container spacing={3}>
          {agents.map((agent: any, index: number) => (
            <Grid item xs={12} md={6} lg={4} key={agent._id || `agent-${index}`}>
              <Paper sx={{ p: 3, height: '100%', display: 'flex', flexDirection: 'column', overflowWrap: 'anywhere' }}>
                <Typography variant="caption" color="primary">{agent.builtin ? text('内置助手','Built-in') : text('自建助手','Custom')}</Typography>
                <Typography variant="h6">{agent.name}</Typography>
                <Typography variant="body2" color="text.secondary">
                  {agent.description}
                </Typography>
                <Box mt="auto" pt={2}>
                  <Button 
                    component={Link} 
                    to={`/app/agents/${agent._id}`}
                    variant="contained"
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