import { Alert } from '@mui/material';
import { ArrowForwardRounded, ChevronRightRounded } from '@mui/icons-material';
import { Link, Navigate } from 'react-router-dom';
import { useSelector } from 'react-redux';
import type { RootState } from '../../store';
import { useInterface } from '../../interface/InterfaceProvider';

export default function Register() {
  const { mode, registrationUrl } = useSelector((state: RootState) => state.auth);
  const { text } = useInterface();

  // Keep the historical route, but legacy mode has no local registration flow.
  if (mode !== 'oidc') return <Navigate to="/auth/login" replace />;

  return <>
    <h1 className="entry-title">{text('创建康复平台账号', 'Create a RehabAssist account')}</h1>
    {registrationUrl ? (
      <p className="entry-description">{text('前往 MedVault 创建统一账号。', 'Create your account with MedVault.')}</p>
    ) : (
      <Alert className="entry-notice" severity="info">
        {text('统一注册入口暂不可用，请先前往统一登录。', 'Registration is currently unavailable. Continue to sign in instead.')}
      </Alert>
    )}
    <div className="entry-actions">
      {registrationUrl && (
        <a className="entry-primary" href={registrationUrl}>
          {text('前往 MedVault 注册', 'Register with MedVault')}<ArrowForwardRounded />
        </a>
      )}
      <div className="entry-secondary">
        {registrationUrl && text('已有账号？', 'Already registered?')}
        <Link className="entry-link" to="/auth/login">{text('返回登录', 'Back to sign in')}<ChevronRightRounded /></Link>
      </div>
    </div>
  </>;
}
