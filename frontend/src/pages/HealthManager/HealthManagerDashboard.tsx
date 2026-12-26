import React from 'react';
import { Outlet } from 'react-router-dom';
import { Box } from '@mui/material';

const HealthManagerDashboard: React.FC = () => {
  return (
    <Box data-role-outlet="">
      <Outlet />
    </Box>
  );
};

export default HealthManagerDashboard; 