import React, { useEffect } from 'react';
import { Box, Typography, Container, Paper } from '@mui/material';
import AuditLogList from '../../components/Admin/AuditLogList';
import { useInterface } from '../../interface/InterfaceProvider';

/**
 * 审计日志页面
 * 用于系统管理员查看系统操作日志
 */
const AuditLogsPage: React.FC = () => {
  const { text } = useInterface();
  useEffect(() => {
    console.log('AuditLogsPage组件已加载');
  }, []);

  return (
    <Container maxWidth="lg" sx={{ mt: 2, mb: 4, px: { xs: 1, sm: 2 } }}>
      <Paper elevation={3} sx={{ p: { xs: 1.5, sm: 3 }, minWidth: 0 }}>
        <Typography variant="h4" component="h1" gutterBottom>
          {text('系统审计日志', 'System audit logs')}
        </Typography>
        <Box sx={{ mt: 3 }}>
          <AuditLogList />
        </Box>
      </Paper>
    </Container>
  );
};

export default AuditLogsPage;
