import React, { useState } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { Link, useLocation } from 'react-router-dom';
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  Divider,
  FormControl,
  Grid,
  IconButton,
  InputLabel,
  Paper,
  TextField,
  Typography,
} from '@mui/material';
import InputAdornment from '@mui/material/InputAdornment';
import OutlinedInput from '@mui/material/OutlinedInput';

import {
  LockOutlined as LockIcon,
  Person as PersonIcon,
  Visibility,
} from '@mui/icons-material';
import VisibilityOff from '@mui/icons-material/VisibilityOff';
import InfoIcon from '@mui/icons-material/Info';

import { CreateAccount, MedVaultLabel } from './EntryLayout';
import AccessRequest from './AccessRequest';
import { AppDispatch, RootState } from '../../store';
import { login, clearAuthError } from '../../store/slices/authSlice';
import { useInterface } from '../../interface/InterfaceProvider';

// 演示登录入口仅限本地开发，需同时满足两个条件：
// 1. dev 构建（import.meta.env.DEV 在生产构建中被 Vite 静态替换为 false，
//    使下方演示凭据字面量整体被死代码消除，不出现在产物中）；
// 2. 显式设置 VITE_ENABLE_DEMO_LOGIN=true（运行时或 dev 环境变量，参见 .env.example）。
const DEMO_LOGIN_ENABLED = import.meta.env.DEV && import.meta.env.VITE_ENABLE_DEMO_LOGIN === 'true';

interface DemoCredentials {
  email: string;
  password: string;
}

type DemoRole = 'admin' | 'doctor' | 'health_manager' | 'patient';

const DEMO_CREDENTIALS: Record<DemoRole, DemoCredentials> | null = DEMO_LOGIN_ENABLED
  ? {
      admin: { email: 'admin@example.com', password: 'Admin123!' }, // 后端创建时的默认密码
      doctor: { email: 'doctor@example.com', password: 'Doctor123!' },
      health_manager: { email: 'liujk@example.com', password: 'Manager123!' },
      patient: { email: 'zhangsan@example.com', password: 'Patient123!' },
    }
  : null;

// 未开启演示登录时返回空凭据，保证各处引用始终可用（对应入口不会渲染）。
const EMPTY_CREDENTIALS: DemoCredentials = { email: '', password: '' };
const demoCredentials = (role: DemoRole): DemoCredentials =>
  DEMO_CREDENTIALS?.[role] ?? EMPTY_CREDENTIALS;

const ADMIN_CREDENTIALS = demoCredentials('admin');
const DOCTOR_CREDENTIALS = demoCredentials('doctor');
const HEALTH_MANAGER_CREDENTIALS = demoCredentials('health_manager');
const PATIENT_CREDENTIALS = demoCredentials('patient');

const Login: React.FC = () => {
  const location = useLocation();
  const { text } = useInterface();
  const dispatch = useDispatch<AppDispatch>();
  const { loginLoading, error, mode, loginUrl, registrationUrl, identityState } = useSelector((state: RootState) => state.auth);

  const isLoading = loginLoading;

  const [formData, setFormData] = useState({
    email: DEMO_LOGIN_ENABLED ? ADMIN_CREDENTIALS.email : '',
    password: DEMO_LOGIN_ENABLED ? ADMIN_CREDENTIALS.password : '',
  });
  const [showPassword, setShowPassword] = useState(false);
  interface FormErrors {
    email?: string;
    password?: string;
  }
  const [formErrors, setFormErrors] = useState({} as FormErrors);

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const { name, value } = e.target;
    setFormData({ ...formData, [name]: value });

    if (formErrors[name as keyof FormErrors]) {
      setFormErrors((prev: FormErrors) => ({ ...prev, [name]: undefined }));
    }

    if (error) dispatch(clearAuthError());
  };

  const validateForm = (): boolean => {
    const errors: FormErrors = {};

    if (!formData.email) {
      errors.email = text('请输入邮箱地址', 'Enter your email address.');
    } else if (!/\S+@\S+\.\S+/.test(formData.email)) {
      errors.email = text('请输入有效的邮箱地址', 'Enter a valid email address.');
    }

    if (!formData.password) {
      errors.password = text('请输入密码', 'Enter your password.');
    } else if (formData.password.length < 6) {
      errors.password = text('密码长度至少为6个字符', 'Use at least 6 characters.');
    }

    setFormErrors(errors);
    return Object.keys(errors).length === 0;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!validateForm()) return;

    try {
      await dispatch(login(formData)).unwrap();
    } catch (err: any) {
      console.error('Login.tsx: 登录 dispatch/unwrap 失败:', err);
    }
  };

  const handleClickShowPassword = () => {
    setShowPassword(!showPassword);
  };

  const fillAdminCredentials = () => {
    setFormData(ADMIN_CREDENTIALS);
    if (error) dispatch(clearAuthError());
  };
  const fillDoctorCredentials = () => {
    setFormData(DOCTOR_CREDENTIALS);
    if (error) dispatch(clearAuthError());
  };
  const fillHealthManagerCredentials = () => {
    setFormData(HEALTH_MANAGER_CREDENTIALS);
    if (error) dispatch(clearAuthError());
  };
  const fillPatientCredentials = () => {
    setFormData(PATIENT_CREDENTIALS);
    if (error) dispatch(clearAuthError());
  };

  const handleQuickLogin = async (type: 'admin' | 'doctor' | 'health_manager' | 'patient') => {
    if (!DEMO_LOGIN_ENABLED) return;
    const credentials = {
      admin: ADMIN_CREDENTIALS,
      doctor: DOCTOR_CREDENTIALS,
      health_manager: HEALTH_MANAGER_CREDENTIALS,
      patient: PATIENT_CREDENTIALS,
    }[type];
    setFormData(credentials);
    if (error) dispatch(clearAuthError());
    try {
      await dispatch(login(credentials)).unwrap();
    } catch {
      // 真实认证错误由authSlice显示；不回退到模拟登录。
    }
  };

  if (mode === 'oidc') {
    if (identityState === 'pending_binding') return <AccessRequest />;

    const failed = Boolean(error) || new URLSearchParams(location.search).has('error')
      || location.pathname === '/auth/oidc/complete';
    return <>
      <h1 className="entry-title">{text('登录康复平台', 'Sign in to RehabAssist')}</h1>
      {failed ? (
        <Alert className="entry-notice" severity="error">
          {error || text('登录验证未完成，请重新尝试', 'Sign-in failed. Try again.')}
        </Alert>
      ) : (
        <p className="entry-description">
          {text('验证身份后将返回 RehabAssist。', 'After verification, you’ll return to RehabAssist.')}
        </p>
      )}
      <div className="entry-actions">
        {loginUrl ? (
          <a className="entry-primary" href={loginUrl}><MedVaultLabel retry={failed} /></a>
        ) : (
          <Alert severity="error">{text('登录入口暂不可用，请刷新重试。', 'Sign-in is unavailable. Refresh to try again.')}</Alert>
        )}
        {registrationUrl && <CreateAccount href={registrationUrl} />}
        <Link className="entry-link" to="/auth/patient-identity">
          {text('患者核验 / 身份证登录', 'Patient verify / ID sign-in')}
        </Link>
      </div>
    </>;
  }

  return (
    <Box component="form" onSubmit={handleSubmit} noValidate>
      <Box sx={{ mb: 3 }}>
        <h1 className="entry-title">
          {text('登录康复平台', 'Sign in to RehabAssist')}
        </h1>
      </Box>

      {error && (
        <Alert severity="error" sx={{ mb: 3, borderRadius: 'var(--radius-control)' }}>
          {error}
        </Alert>
      )}

      {DEMO_LOGIN_ENABLED && (
        <>
          <Box sx={{ mb: 3 }}>
            <Typography variant="subtitle2" gutterBottom>
              {text('快速演示登录（后端认证）:', 'Quick demo sign-in (backend authenticated):')}
            </Typography>
            <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
              <Button variant="contained" color="primary" size="small" onClick={() => handleQuickLogin('admin')} disabled={isLoading}>
                {text('管理员登录', 'Admin sign-in')}
              </Button>
              <Button variant="contained" color="secondary" size="small" onClick={() => handleQuickLogin('doctor')} disabled={isLoading}>
                {text('医生登录', 'Doctor sign-in')}
              </Button>
              <Button variant="contained" color="warning" size="small" onClick={() => handleQuickLogin('health_manager')} disabled={isLoading}>
                {text('康复治疗师登录', 'Rehabilitation therapist sign-in')}
              </Button>
              <Button variant="contained" color="success" size="small" onClick={() => handleQuickLogin('patient')} disabled={isLoading}>
                {text('患者登录', 'Patient sign-in')}
              </Button>
            </Box>
          </Box>

          <Paper
            variant="outlined"
            sx={{
              p: 2,
              mb: 3,
              backgroundColor: 'primary.light',
              borderColor: 'divider',
              borderRadius: 'var(--radius-inset)',
            }}
          >
            <Box display="flex" flexDirection="column" gap={1}>
              <Box display="flex" alignItems="center">
                <InfoIcon color="primary" sx={{ mr: 1 }} />
                <Typography variant="body2" fontWeight="medium" color="primary.dark">
                  {text('演示账号', 'Demo accounts')}
                </Typography>
              </Box>

              <Box sx={{ mt: 1 }}>
                <Typography variant="subtitle2" color="text.primary">
                  {text('管理员账号:', 'Admin account:')}
                </Typography>
                <Typography variant="body2" color="text.secondary" sx={{ wordBreak: 'break-all' }}>
                  邮箱: {ADMIN_CREDENTIALS.email} <br />
                  密码: {ADMIN_CREDENTIALS.password}
                </Typography>
                <Button size="small" variant="outlined" color="primary" sx={{ mt: 1 }} onClick={fillAdminCredentials}>
                  使用此账号
                </Button>
              </Box>

              <Divider sx={{ my: 1 }} />

              <Box>
                <Typography variant="subtitle2" color="text.primary">
                  {text('医生账号:', 'Doctor account:')}
                </Typography>
                <Typography variant="body2" color="text.secondary" sx={{ wordBreak: 'break-all' }}>
                  邮箱: {DOCTOR_CREDENTIALS.email} <br />
                  密码: {DOCTOR_CREDENTIALS.password}
                </Typography>
                <Button size="small" variant="outlined" color="secondary" sx={{ mt: 1 }} onClick={fillDoctorCredentials}>
                  使用此账号
                </Button>
              </Box>

              <Divider sx={{ my: 1 }} />

              <Box>
                <Typography variant="subtitle2" color="text.primary">
                  {text('康复治疗师账号:', 'Rehabilitation therapist account:')}
                </Typography>
                <Typography variant="body2" color="text.secondary" sx={{ wordBreak: 'break-all' }}>
                  邮箱: {HEALTH_MANAGER_CREDENTIALS.email} <br />
                  密码: {HEALTH_MANAGER_CREDENTIALS.password}
                </Typography>
                <Button size="small" variant="outlined" color="warning" sx={{ mt: 1 }} onClick={fillHealthManagerCredentials}>
                  使用此账号
                </Button>
              </Box>

              <Divider sx={{ my: 1 }} />

              <Box>
                <Typography variant="subtitle2" color="text.primary">
                  {text('患者账号:', 'Patient account:')}
                </Typography>
                <Typography variant="body2" color="text.secondary" sx={{ wordBreak: 'break-all' }}>
                  邮箱: {PATIENT_CREDENTIALS.email} <br />
                  密码: {PATIENT_CREDENTIALS.password}
                </Typography>
                <Button size="small" variant="outlined" color="success" sx={{ mt: 1 }} onClick={fillPatientCredentials}>
                  使用此账号
                </Button>
              </Box>
            </Box>
          </Paper>
        </>
      )}

      <Grid container spacing={2}>
        <Grid item xs={12}>
          <TextField
            required
            fullWidth
            id="email"
            label={text('邮箱地址', 'Email address')}
            name="email"
            autoComplete="email"
            autoFocus
            value={formData.email}
            onChange={handleChange}
            error={!!formErrors.email}
            helperText={formErrors.email}
            InputProps={{
              startAdornment: (
                <InputAdornment position="start">
                  <PersonIcon fontSize="small" />
                </InputAdornment>
              ),
            }}
          />
        </Grid>
        <Grid item xs={12}>
          <FormControl variant="outlined" fullWidth required error={!!formErrors.password}>
            <InputLabel htmlFor="password">{text('密码', 'Password')}</InputLabel>
            <OutlinedInput
              id="password"
              name="password"
              aria-describedby={formErrors.password ? 'password-error' : undefined}
              type={showPassword ? 'text' : 'password'}
              value={formData.password}
              onChange={handleChange}
              autoComplete="current-password"
              startAdornment={
                <InputAdornment position="start">
                  <LockIcon fontSize="small" />
                </InputAdornment>
              }
              endAdornment={
                <InputAdornment position="end">
                  <IconButton
                    aria-label={text('切换密码可见性', 'Toggle password visibility')}
                    aria-pressed={showPassword}
                    onClick={handleClickShowPassword}
                    edge="end"
                  >
                    {showPassword ? <VisibilityOff /> : <Visibility />}
                  </IconButton>
                </InputAdornment>
              }
              label={text('密码', 'Password')}
            />
            {formErrors.password && (
              <Typography id="password-error" variant="caption" color="error" sx={{ mt: 0.5, ml: 2 }}>
                {formErrors.password}
              </Typography>
            )}
          </FormControl>
        </Grid>
      </Grid>

      <Box mt={3}>
        <button className="entry-primary" type="submit" disabled={isLoading} aria-busy={isLoading}>
          {isLoading ? (
            <Box sx={{ display: 'flex', alignItems: 'center' }}>
              <CircularProgress size={22} sx={{ mr: 1, color: 'inherit' }} />
              <span>{text('登录中...', 'Signing in...')}</span>
            </Box>
          ) : (
            text('登录', 'Sign in')
          )}
        </button>
      </Box>
      <Box mt={2} textAlign="center">
        <Link className="entry-link" to="/auth/patient-identity">
          {text('患者核验 / 激活与登录', 'Patient verify / activate & sign in')}
        </Link>
      </Box>
    </Box>
  );
};

export default Login;
