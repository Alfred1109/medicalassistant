import React, { useState, useEffect } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { useLocation } from 'react-router-dom';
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
  MenuItem,
  Paper,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import { alpha } from '@mui/material/styles';
import InputAdornment from '@mui/material/InputAdornment';
import OutlinedInput from '@mui/material/OutlinedInput';

import {
  ArrowForward,
  LockOutlined as LockIcon,
  Person as PersonIcon,
  VerifiedUserOutlined,
  Visibility,
} from '@mui/icons-material';
import VisibilityOff from '@mui/icons-material/VisibilityOff';
import InfoIcon from '@mui/icons-material/Info';

import httpClient from '../../services/httpClient';
import { AppDispatch, RootState } from '../../store';
import { login, clearAuthError, checkAuthStatus, signOut } from '../../store/slices/authSlice';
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
  const [requestedRole, setRequestedRole] = useState('patient');
  const [applicationNote, setApplicationNote] = useState('');
  const [applicationStatus, setApplicationStatus] = useState('');
  const [applicationError, setApplicationError] = useState('');

  useEffect(() => {
    if (identityState !== 'pending_binding') return;
    httpClient
      .get('/auth/access-applications/mine')
      .then(({ data }) => {
        if (data?.status === 'pending') setApplicationStatus('申请已提交，等待管理员关联到已有人员。');
        if (data?.status === 'rejected') setApplicationError(data.reason ? `上次申请未通过：${data.reason}` : '上次申请未通过。');
      })
      .catch(() => undefined);
  }, [identityState]);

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
      errors.email = '请输入邮箱地址';
    } else if (!/\S+@\S+\.\S+/.test(formData.email)) {
      errors.email = '请输入有效的邮箱地址';
    }

    if (!formData.password) {
      errors.password = '请输入密码';
    } else if (formData.password.length < 6) {
      errors.password = '密码长度至少为6个字符';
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
    const callbackFailed = new URLSearchParams(location.search).has('error');
    const returnedWithoutSession = location.pathname === '/auth/oidc/complete' && identityState !== 'pending_binding';
    const awaitingLinkage = identityState === 'pending_binding';

    return (
      <Stack spacing={2.25}>
        <Box>
          <Box
            sx={(theme) => ({
              display: 'inline-flex',
              alignItems: 'center',
              gap: 0.75,
              px: 1.25,
              py: 0.5,
              mb: 1.25,
              borderRadius: '999px',
              bgcolor: alpha(theme.palette.primary.main, 0.1),
              color: theme.palette.mode === 'dark' ? 'primary.light' : 'primary.dark',
              fontSize: '0.75rem',
              fontWeight: 600,
            })}
          >
            <VerifiedUserOutlined sx={{ fontSize: 15 }} />
            <span>{awaitingLinkage ? text('身份已验证 · 待关联', 'Verified · Pending Linkage') : text('MedVault 统一登录', 'MedVault Sign-In')}</span>
          </Box>
          <Typography component="h1" variant="h5" fontWeight={700} gutterBottom>
            {awaitingLinkage ? text('申请康复平台接入', 'Request platform access') : text('登录康复平台', 'Sign in to RehabAssist')}
          </Typography>
          {!awaitingLinkage && (
            <Typography variant="body2" color="text.secondary" sx={{ lineHeight: 1.6 }}>
              {text('与问卷系统共用 MedVault 账号。', 'RehabAssist and the questionnaire system share your MedVault account.')}
            </Typography>
          )}
        </Box>

        {(error || callbackFailed || returnedWithoutSession) && (
          <Alert severity="error" sx={{ borderRadius: '12px' }}>
            {error || text('登录验证未完成，请重新尝试', 'Sign-in verification did not complete. Please try again.')}
          </Alert>
        )}

        {awaitingLinkage && (
          <Alert severity="info" sx={{ borderRadius: '12px' }}>
            {text(
              '身份已验证，账号尚待关联或重新审核。完成关联前无法访问业务资料。',
              'Your identity is verified, but your account is awaiting linkage or review. Business records are unavailable until it is linked.',
            )}
          </Alert>
        )}

        {awaitingLinkage && (
          <Box
            component="form"
            sx={{ textAlign: 'left' }}
            onSubmit={async (event) => {
              event.preventDefault();
              setApplicationError('');
              try {
                const { data } = await httpClient.post('/auth/access-applications', {
                  requested_role: requestedRole,
                  note: applicationNote,
                });
                setApplicationStatus(
                  data.status === 'pending'
                    ? text('申请已提交，等待管理员关联到已有人员。', 'Request submitted. An administrator will link it to an existing person.')
                    : text('申请已处理。', 'Request processed.'),
                );
              } catch {
                setApplicationError(
                  text('申请没有提交成功。请确认当前登录仍待关联。', 'The request could not be submitted. Confirm this account is still awaiting linkage.'),
                );
              }
            }}
          >
            <Stack spacing={1.5}>
              <TextField
                select
                fullWidth
                size="small"
                label={text('申请角色', 'Requested role')}
                value={requestedRole}
                onChange={(event) => setRequestedRole(event.target.value)}
              >
                <MenuItem value="patient">{text('患者', 'Patient')}</MenuItem>
                <MenuItem value="doctor">{text('医生', 'Doctor')}</MenuItem>
                <MenuItem value="health_manager">{text('康复治疗师', 'Rehabilitation therapist')}</MenuItem>
              </TextField>
              <TextField
                fullWidth
                size="small"
                label={text('补充说明', 'Additional details')}
                value={applicationNote}
                onChange={(event) => setApplicationNote(event.target.value)}
              />
              {applicationStatus && (
                <Alert severity="success" sx={{ borderRadius: '12px' }}>
                  {applicationStatus}
                </Alert>
              )}
              {applicationError && (
                <Alert severity="error" sx={{ borderRadius: '12px' }}>
                  {applicationError}
                </Alert>
              )}
              <Button type="submit" variant="outlined" fullWidth>
                {text('提交接入申请', 'Submit access request')}
              </Button>
            </Stack>
          </Box>
        )}

        {!awaitingLinkage && (
          <Button
            variant="contained"
            fullWidth
            href={loginUrl || undefined}
            disabled={!loginUrl}
            endIcon={<ArrowForward />}
            sx={{ minHeight: 48 }}
          >
            {text('使用 MedVault 账号登录', 'Sign in with your MedVault account')}
          </Button>
        )}

        {registrationUrl && !awaitingLinkage && (
          <Box sx={{ display: 'flex', justifyContent: 'center', alignItems: 'center', flexWrap: 'wrap', gap: 0.5 }}>
            <Typography variant="body2" color="text.secondary">
              {text('还没有统一账号？', 'New to RehabAssist?')}
            </Typography>
            <Button href={registrationUrl} sx={{ minHeight: 40, fontWeight: 600 }}>
              {text('创建账号', 'Create an account')}
            </Button>
          </Box>
        )}

        {awaitingLinkage && (
          <Box sx={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 1, pt: 0.5 }}>
            <Button onClick={() => dispatch(checkAuthStatus())} sx={{ minHeight: 40 }}>
              {text('重新检查关联状态', 'Check linkage status')}
            </Button>
            <Button color="inherit" onClick={() => dispatch(signOut())} sx={{ minHeight: 40 }}>
              {text('退出当前身份', 'Sign out')}
            </Button>
          </Box>
        )}
      </Stack>
    );
  }

  return (
    <Box component="form" onSubmit={handleSubmit} noValidate>
      <Box sx={{ mb: 3 }}>
        <Typography component="h1" variant="h5" fontWeight={700} gutterBottom>
          {text('登录康复平台', 'Sign in to RehabAssist')}
        </Typography>
        <Typography variant="body2" color="text.secondary" sx={{ lineHeight: 1.6 }}>
          {text('使用邮箱和密码登录。', 'Sign in with your email address and password.')}
        </Typography>
      </Box>

      {error && (
        <Alert severity="error" sx={{ mb: 3, borderRadius: '12px' }}>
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
              borderRadius: '14px',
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
              <Typography variant="caption" color="error" sx={{ mt: 0.5, ml: 2 }}>
                {formErrors.password}
              </Typography>
            )}
          </FormControl>
        </Grid>
      </Grid>

      <Box mt={3}>
        <Button type="submit" fullWidth variant="contained" size="large" disabled={isLoading} sx={{ minHeight: 48 }}>
          {isLoading ? (
            <Box sx={{ display: 'flex', alignItems: 'center' }}>
              <CircularProgress size={22} sx={{ mr: 1, color: 'inherit' }} />
              <span>{text('登录中...', 'Signing in...')}</span>
            </Box>
          ) : (
            text('登录', 'Sign in')
          )}
        </Button>
      </Box>
    </Box>
  );
};

export default Login;
