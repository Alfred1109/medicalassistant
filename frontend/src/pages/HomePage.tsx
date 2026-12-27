import { Alert } from '@mui/material';
import { ArrowForwardRounded } from '@mui/icons-material';
import { useDispatch, useSelector } from 'react-redux';
import { Link } from 'react-router-dom';
import { getRoleHomePath } from '../config/appRoutes';
import { useInterface } from '../interface/InterfaceProvider';
import type { AppDispatch, RootState } from '../store';
import { checkAuthStatus } from '../store/slices/authSlice';
import EntryLayout, { CreateAccount, MedVaultLabel } from './Auth/EntryLayout';

function HomeActions() {
  const { text } = useInterface();
  const dispatch = useDispatch<AppDispatch>();
  const { user, token, mode, checking, identityState, loginUrl, registrationUrl } = useSelector((state: RootState) => state.auth);

  if (checking) return <button key="checking" className="entry-primary" type="button" disabled aria-busy="true">
    {text('正在检查登录状态…', 'Checking sign-in…')}
  </button>;
  if (user && (mode === 'oidc' || token)) return (
    <Link className="entry-primary" to={getRoleHomePath(user.role)}>
      {text('进入我的工作台', 'Open my workspace')}<ArrowForwardRounded />
    </Link>
  );
  if (identityState === 'pending_binding' || mode === 'legacy') return (
    <Link className="entry-primary" to="/auth/login">
      {identityState === 'pending_binding'
        ? text('查看接入状态', 'Check access status')
        : text('登录康复平台', 'Sign in to RehabAssist')}
      <ArrowForwardRounded />
    </Link>
  );
  if (!mode || !loginUrl) return <>
    <Alert severity="error">{text('登录入口暂时不可用，请重新连接。', 'Sign-in is unavailable. Please reconnect.')}</Alert>
    <button className="entry-primary" type="button" onClick={() => dispatch(checkAuthStatus())}>
      {text('重新连接', 'Reconnect')}
    </button>
  </>;
  return <>
    <button className="entry-primary" type="button" onClick={() => window.location.assign(loginUrl)}>
      <MedVaultLabel />
    </button>
    {registrationUrl && <CreateAccount href={registrationUrl} />}
  </>;
}

export default function HomePage() {
  const { text } = useInterface();
  return (
    <EntryLayout variant="home">
      <h1 className="entry-title">
        <span>{text('康复路上，', 'Moving forward,')}</span>{text('', ' ')}<span>{text('一起向前。', 'together.')}</span>
      </h1>
      <p className="entry-description">
        {text('查看康复计划，记录训练，跟进随访。', 'View your care plan, log training and track follow-ups.')}
      </p>
      <div className="entry-actions"><HomeActions /></div>
    </EntryLayout>
  );
}
