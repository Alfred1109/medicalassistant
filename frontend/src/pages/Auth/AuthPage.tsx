import { useSelector } from 'react-redux';
import { Outlet } from 'react-router-dom';
import type { RootState } from '../../store';
import EntryLayout from './EntryLayout';

export default function AuthPage() {
  const { mode, identityState } = useSelector((state: RootState) => state.auth);
  const variant = mode === 'legacy' ? 'legacy' : identityState === 'pending_binding' ? 'pending' : 'auth';
  return <EntryLayout variant={variant}><Outlet /></EntryLayout>;
}
