import React from 'react';
import { Navigate } from 'react-router-dom';
import { useSelector } from 'react-redux';
import { RootState } from '../store';
import { getRoleHomePath } from '../config/appRoutes';

/** The /app root must not expose a cross-role link directory. */
const IndexPage: React.FC = () => {
  const role = useSelector((state: RootState) => state.auth.user?.role);
  return <Navigate to={getRoleHomePath(role)} replace />;
};

export default IndexPage;
