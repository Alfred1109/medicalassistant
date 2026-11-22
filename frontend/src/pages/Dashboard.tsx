import React from 'react';
import { Navigate } from 'react-router-dom';
import { useSelector } from 'react-redux';
import { RootState } from '../store';
import { getRoleHomePath } from '../config/appRoutes';

/** Keep the legacy generic dashboard URL as a role-aware landing redirect. */
const Dashboard: React.FC = () => {
  const role = useSelector((state: RootState) => state.auth.user?.role);
  return <Navigate to={getRoleHomePath(role)} replace />;
};

export default Dashboard;
