import React from 'react';
import { Container } from '@mui/material';
import AuditLogList from '../../components/Admin/AuditLogList';

/**
 * 审计日志页面
 * 用于系统管理员查看系统操作日志
 */
const AuditLogsPage: React.FC = () => {
  return (
    <Container maxWidth="lg" sx={{ mt: 2, mb: 4, px: { xs: 1, sm: 2 } }}>
      <AuditLogList />
    </Container>
  );
};

export default AuditLogsPage;
