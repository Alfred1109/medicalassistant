import React from 'react';
import { Outlet } from 'react-router-dom';
import { Box } from '@mui/material';

const DoctorDashboard: React.FC = () => {
  return (
    <Box data-role-outlet="">
      <Outlet />
    </Box>
  );
};

export default DoctorDashboard; 