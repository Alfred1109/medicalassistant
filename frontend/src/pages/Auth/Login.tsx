import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { Navigate, useNavigate } from 'react-router-dom';
import {
  Box,
  Button,
  CircularProgress,
  Divider,
  FormControl,
  Grid,
  MenuItem,
  IconButton,
  InputLabel,
  TextField,
  Typography,
  Alert,
  Paper,
} from '@mui/material';
import InputAdornment from '@mui/material/InputAdornment';
import OutlinedInput from '@mui/material/OutlinedInput';

import {
  Visibility,
  LockOutlined as LockIcon,
  Person as PersonIcon,
} from '@mui/icons-material';
import VisibilityOff from '@mui/icons-material/VisibilityOff';
import InfoIcon from '@mui/icons-material/Info';

import httpClient from '../../services/httpClient';
import { AppDispatch, RootState } from '../../store';
import { login, clearAuthError, checkAuthStatus, signOut, User } from '../../store/slices/authSlice';
import { useInterface } from '../../interface/InterfaceProvider';
import { getRoleHomePath } from '../../config/appRoutes';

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

// 管理员账号信息
const ADMIN_CREDENTIALS = demoCredentials('admin');

// 医生账号信息
const DOCTOR_CREDENTIALS = demoCredentials('doctor');

// 健康管理师账号信息
const HEALTH_MANAGER_CREDENTIALS = demoCredentials('health_manager');

// 患者账号信息
const PATIENT_CREDENTIALS = demoCredentials('patient');

// 添加防抖函数
const debounce = (func: Function, wait: number) => {
  let timeout: ReturnType<typeof setTimeout>;
  return function executedFunction(...args: any[]) {
    const later = () => {
      clearTimeout(timeout);
      func(...args);
    };
    clearTimeout(timeout);
    timeout = setTimeout(later, wait);
  };
};

const Login: React.FC = () => {
  const navigate = useNavigate();
  const { text } = useInterface();
  const dispatch = useDispatch<AppDispatch>();
  const { loginLoading, error, user, token, mode, loginUrl, registrationUrl, identityState } = useSelector((state: RootState) => state.auth);

  // 添加上一次用户状态的引用，用于比较
  const prevUserRef = useRef<User | null>(null);
  const prevTokenRef = useRef<string | null>(null);

  const isLoading = loginLoading;

  const [formData, setFormData] = useState({
    email: DEMO_LOGIN_ENABLED ? ADMIN_CREDENTIALS.email : '',
    password: DEMO_LOGIN_ENABLED ? ADMIN_CREDENTIALS.password : ''
  });
  const [showPassword, setShowPassword] = useState(false);
  // 定义FormErrors接口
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
    httpClient.get('/auth/access-applications/mine').then(({ data }) => {
      if (data?.status === 'pending') setApplicationStatus('申请已提交，等待管理员关联到已有人员。');
      if (data?.status === 'rejected') setApplicationError(data.reason ? `上次申请未通过：${data.reason}` : '上次申请未通过。');
    }).catch(() => undefined);
  }, [identityState]);

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const { name, value } = e.target;
    setFormData({ ...formData, [name]: value });

    // 清除相关字段的错误
    if (formErrors[name as keyof FormErrors]) {
      setFormErrors((prev: FormErrors) => ({ ...prev, [name]: undefined }));
    }

    // 清除Redux错误状态
    if (error) dispatch(clearAuthError());
  };

  // 验证表单
  const validateForm = (): boolean => {
    const errors: FormErrors = {};

    // 验证邮箱
    if (!formData.email) {
      errors.email = '请输入邮箱地址';
    } else if (!/\S+@\S+\.\S+/.test(formData.email)) {
      errors.email = '请输入有效的邮箱地址';
    }

    // 验证密码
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

    // 表单验证
    if (!validateForm()) {
      return;
    }

    try {
      await dispatch(login(formData)).unwrap();
    } catch (err: any) {
      console.error('Login.tsx: 登录 dispatch/unwrap 失败:', err);
      // 错误状态 (err) 会被 authSlice 的 rejected case 更新到 Redux store 的 error 字段
      // UI 会通过 useSelector((state) => state.auth.error) 来显示错误
      // 这里不需要再次 setFormErrors，除非是特定于此组件的、非API相关的表单错误
      // 例如，如果 err 是我们自定义的超时并且没有设置到Redux的error中，可以在这里处理
      // 但我们之前的逻辑是把超时信息也 rejectWithValue，所以它会进入 Redux error
    }
  };

  // 根据用户角色进行跳转，使用useCallback避免无限重渲染
  const redirectBasedOnRole = useCallback((role: string) => {
    const targetPath = getRoleHomePath(role);

    // 避免重复导航到相同路径
    if (window.location.pathname !== targetPath) {
      console.log(`Login.tsx: 跳转到 ${targetPath}`);
      navigate(targetPath, { replace: true }); // 使用replace模式避免导航历史堆积
    } else {
      console.log('Login.tsx: 已在目标路径，不进行跳转');
    }
  }, [navigate]);

  // 使用防抖处理的redirect函数
  const debouncedRedirect = useCallback(
    debounce((role: string) => redirectBasedOnRole(role), 300),
    [redirectBasedOnRole]
  );

  // 根据已认证用户的角色处理登录后导航
  useEffect(() => {
    // 只有当用户或令牌状态实际变化时才执行重定向
    const userChanged = user !== prevUserRef.current;
    const tokenChanged = token !== prevTokenRef.current;

    if (user && (mode === 'oidc' || token) && (userChanged || tokenChanged) && !new URLSearchParams(window.location.search).has('error')) {
      // 更新引用值
      prevUserRef.current = user;
      prevTokenRef.current = token;

      // 使用防抖函数来避免短时间内多次导航
      debouncedRedirect(user.role);
    }
  }, [user, token, mode, debouncedRedirect]);

  const handleClickShowPassword = () => {
    setShowPassword(!showPassword);
  };

  // 填充管理员账号
  const fillAdminCredentials = () => {
    setFormData(ADMIN_CREDENTIALS);
    if (error) dispatch(clearAuthError());
  };

  // 填充医生账号
  const fillDoctorCredentials = () => {
    setFormData(DOCTOR_CREDENTIALS);
    if (error) dispatch(clearAuthError());
  };

  // 填充健康管理师账号
  const fillHealthManagerCredentials = () => {
    setFormData(HEALTH_MANAGER_CREDENTIALS);
    if (error) dispatch(clearAuthError());
  };

  // 填充患者账号
  const fillPatientCredentials = () => {
    setFormData(PATIENT_CREDENTIALS);
    if (error) dispatch(clearAuthError());
  };

  // 开发演示使用与普通登录相同的后端认证，不生成模拟令牌或角色。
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
    const callbackFailed = new URLSearchParams(window.location.search).has('error');
    const awaitingLinkage = identityState === 'pending_binding';
    if (!callbackFailed && !awaitingLinkage && !error) return <Navigate to="/" replace />;
    return <Box>
      <Typography component="h1" variant="h5" fontWeight={700} gutterBottom>
        {awaitingLinkage ? text('申请康复平台接入', 'Request platform access') : text('登录康复平台', 'Sign in to RehabAssist')}
      </Typography>
      {!awaitingLinkage && <Typography variant="body2" color="text.secondary" sx={{ mb: 2.5 }}>
        {text('可使用问卷系统的用户名和密码登录。', 'Sign in with your questionnaire username and password.')}
      </Typography>}
      {(error || callbackFailed) && <Alert severity="error" sx={{ mb: 2 }}>{error || text('登录验证未完成，请重新尝试', 'Sign-in verification did not complete. Please try again.')}</Alert>}
      {identityState === 'pending_binding' && <Alert severity="info" sx={{ mb: 2 }}>{text('身份已验证，账号尚待关联或重新审核。完成关联前无法访问业务资料。', 'Your identity is verified, but your account is awaiting linkage or review. Business records are unavailable until it is linked.')}</Alert>}
      {identityState === 'pending_binding' && <Box component="form" sx={{ mb: 2, textAlign: 'left' }} onSubmit={async event => {
        event.preventDefault();
        setApplicationError('');
        try {
          const { data } = await httpClient.post('/auth/access-applications', { requested_role: requestedRole, note: applicationNote });
          setApplicationStatus(data.status === 'pending' ? text('申请已提交，等待管理员关联到已有人员。', 'Request submitted. An administrator will link it to an existing person.') : text('申请已处理。', 'Request processed.'));
        } catch {
          setApplicationError(text('申请没有提交成功。请确认当前登录仍待关联。', 'The request could not be submitted. Confirm this account is still awaiting linkage.'));
        }
      }}>
        <TextField select fullWidth size="small" label={text('申请角色', 'Requested role')} value={requestedRole} sx={{ mb: 1 }}
          onChange={event => setRequestedRole(event.target.value)}>
          <MenuItem value="patient">{text('患者', 'Patient')}</MenuItem>
          <MenuItem value="doctor">{text('医生', 'Doctor')}</MenuItem>
          <MenuItem value="health_manager">{text('健管师', 'Health manager')}</MenuItem>
        </TextField>
        <TextField fullWidth size="small" label={text('补充说明', 'Additional details')} value={applicationNote} sx={{ mb: 1 }}
          onChange={event => setApplicationNote(event.target.value)} />
        {applicationStatus && <Alert severity="success" sx={{ mb: 1 }}>{applicationStatus}</Alert>}
        {applicationError && <Alert severity="error" sx={{ mb: 1 }}>{applicationError}</Alert>}
        <Button type="submit" variant="outlined" fullWidth>{text('提交接入申请', 'Submit access request')}</Button>
      </Box>}
      <Button variant="contained" fullWidth disabled={!loginUrl} sx={{ minHeight: 46 }} onClick={() => { if (loginUrl) window.location.assign(loginUrl); }}>
        {text('前往登录', 'Continue to sign in')}
      </Button>
      {registrationUrl && !awaitingLinkage && (
        <Box sx={{ mt: 1, display: 'flex', justifyContent: 'center', alignItems: 'center', flexWrap: 'wrap' }}>
          <Typography variant="body2" color="text.secondary">{text('还没有统一账号？', 'New to RehabAssist?')}</Typography>
          <Button href={registrationUrl} sx={{ minHeight: 40 }}>{text('创建账号', 'Create an account')}</Button>
        </Box>
      )}
      {identityState === 'pending_binding' && <Box sx={{ mt: 2 }}>
        <Button onClick={() => dispatch(checkAuthStatus())}>{text('重新检查关联状态', 'Check linkage status')}</Button>
        <Button onClick={() => dispatch(signOut())}>{text('退出当前身份', 'Sign out')}</Button>
      </Box>}
    </Box>;
  }

  return (
    <Box component="form" onSubmit={handleSubmit} noValidate>
      <Box sx={{ mb: 3 }}>
        <Typography component="h1" variant="h5" fontWeight={700} gutterBottom>
          {text('登录康复平台', 'Sign in to RehabAssist')}
        </Typography>
        <Typography variant="body2" color="text.secondary">
          {text('使用邮箱和密码登录。', 'Sign in with your email address and password.')}
        </Typography>
      </Box>

      {error && (
        <Alert severity="error" sx={{ mb: 3 }}>
          {error}
        </Alert>
      )}

      {DEMO_LOGIN_ENABLED && <>
      {/* 快速演示登录按钮组 */}
      <Box sx={{ mb: 3 }}>
        <Typography variant="subtitle2" gutterBottom>
          {text('快速演示登录（后端认证）:', 'Quick demo sign-in (backend authenticated):')}
        </Typography>
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
          <Button
            variant="contained"
            color="primary"
            size="small"
            onClick={() => handleQuickLogin('admin')}
            disabled={isLoading}
          >
            {text('管理员登录', 'Admin sign-in')}
          </Button>
          <Button
            variant="contained"
            color="secondary"
            size="small"
            onClick={() => handleQuickLogin('doctor')}
            disabled={isLoading}
          >
            {text('医生登录', 'Doctor sign-in')}
          </Button>
          <Button
            variant="contained"
            color="warning"
            size="small"
            onClick={() => handleQuickLogin('health_manager')}
            disabled={isLoading}
          >
            {text('健康管理师登录', 'Health manager sign-in')}
          </Button>
          <Button
            variant="contained"
            color="success"
            size="small"
            onClick={() => handleQuickLogin('patient')}
            disabled={isLoading}
          >
            {text('患者登录', 'Patient sign-in')}
          </Button>
        </Box>
      </Box>

      {/* 账号提示 */}
      <Paper
        variant="outlined"
        sx={{
          p: 2,
          mb: 3,
          backgroundColor: '#f5f8ff',
          borderColor: '#c2d6ff'
        }}
      >
        <Box display="flex" flexDirection="column" gap={1}>
          <Box display="flex" alignItems="center">
            <InfoIcon color="primary" sx={{ mr: 1 }} />
            <Typography variant="body2" fontWeight="medium" color="primary.main">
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
            <Button
              size="small"
              variant="outlined"
              color="primary"
              sx={{ mt: 1 }}
              onClick={fillAdminCredentials}
            >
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
            <Button
              size="small"
              variant="outlined"
              color="secondary"
              sx={{ mt: 1 }}
              onClick={fillDoctorCredentials}
            >
              使用此账号
            </Button>
          </Box>

          <Divider sx={{ my: 1 }} />

          <Box>
            <Typography variant="subtitle2" color="text.primary">
              {text('健康管理师账号:', 'Health manager account:')}
            </Typography>
            <Typography variant="body2" color="text.secondary" sx={{ wordBreak: 'break-all' }}>
              邮箱: {HEALTH_MANAGER_CREDENTIALS.email} <br />
              密码: {HEALTH_MANAGER_CREDENTIALS.password}
            </Typography>
            <Button
              size="small"
              variant="outlined"
              color="warning"
              sx={{ mt: 1 }}
              onClick={fillHealthManagerCredentials}
            >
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
            <Button
              size="small"
              variant="outlined"
              color="success"
              sx={{ mt: 1 }}
              onClick={fillPatientCredentials}
            >
              使用此账号
            </Button>
          </Box>
        </Box>
      </Paper>
      </>}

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
        <Button
          type="submit"
          fullWidth
          variant="contained"
          size="large"
          disabled={isLoading}
          sx={{ minHeight: 46 }}
        >
          {isLoading ? (
            <Box sx={{ display: 'flex', alignItems: 'center' }}>
              <CircularProgress size={24} sx={{ mr: 1, color: 'grey.400' }} />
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
