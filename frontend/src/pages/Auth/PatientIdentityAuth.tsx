import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  Alert, Box, Button, CircularProgress, Stack, Tab, Tabs, TextField, Typography,
} from '@mui/material';
import httpClient from '../../services/httpClient';
import { useInterface } from '../../interface/InterfaceProvider';

const BASE = '/integrations/forms/patient-identity';

type LookupStep = 'idle' | 'has_account' | 'archive_exists' | 'not_found';

function extractMessage(error: unknown, fallback: string) {
  const detail = (error as { response?: { data?: { detail?: { message?: string } | string } } })?.response?.data?.detail;
  if (typeof detail === 'string') return detail;
  if (detail && typeof detail === 'object' && typeof detail.message === 'string') return detail.message;
  return fallback;
}

export default function PatientIdentityAuth() {
  const { text } = useInterface();
  const navigate = useNavigate();
  const [tab, setTab] = useState(0);
  const [name, setName] = useState('');
  const [idCard, setIdCard] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [lookupStep, setLookupStep] = useState<LookupStep>('idle');
  const [matchedName, setMatchedName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const completeSession = (data: { access_token: string; token_type?: string; user: { id: string; name: string; role: string; email: string } }) => {
    localStorage.setItem('token', data.access_token);
    localStorage.setItem('userRole', data.user.role);
    navigate('/app/patient', { replace: true });
    window.location.reload();
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setNotice('');
    setBusy(true);
    try {
      const { data } = await httpClient.post(`${BASE}/login`, {
        id_card_no: idCard.trim(),
        password,
      });
      completeSession(data);
    } catch (err) {
      setError(extractMessage(err, text('登录失败，请核对身份证号与密码。', 'Sign-in failed. Check your ID number and password.')));
    } finally {
      setBusy(false);
    }
  };

  const handleLookup = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setNotice('');
    setBusy(true);
    try {
      const { data } = await httpClient.post(`${BASE}/lookup`, {
        name: name.trim(),
        id_card_no: idCard.trim(),
      });
      setMatchedName(data.name || name.trim());
      setLookupStep(data.status as LookupStep);
      if (data.status === 'has_account') {
        setNotice(text('该患者已激活账号，请切换到「患者登录」使用自设密码登录。', 'Account already activated. Please switch to Sign in.'));
      } else if (data.status === 'archive_exists') {
        setNotice(text('已在问卷平台匹配到档案，请设置登录密码（至少 8 位）完成激活。', 'Archive matched! Set a password (min 8 chars) to activate your account.'));
      } else {
        setNotice(text('未查到已有档案，请补充手机号并设置密码，系统将同步创建问卷平台档案。', 'No existing archive found. Fill in your details and set a password to create one.'));
      }
    } catch (err) {
      setError(extractMessage(err, text('核验失败，请检查姓名与身份证号。', 'Verification failed.')));
    } finally {
      setBusy(false);
    }
  };

  const handleActivateOrRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (password.length < 8) {
      setError(text('密码长度至少需要 8 位。', 'Password must be at least 8 characters.'));
      return;
    }
    if (password !== confirmPassword) {
      setError(text('两次输入的密码不一致。', 'Passwords do not match.'));
      return;
    }
    setBusy(true);
    try {
      const endpoint = lookupStep === 'archive_exists' ? `${BASE}/activate` : `${BASE}/register`;
      const body = lookupStep === 'archive_exists'
        ? { name: name.trim(), id_card_no: idCard.trim(), password }
        : { name: name.trim(), id_card_no: idCard.trim(), password, phone: phone.trim() || undefined };
      const { data } = await httpClient.post(endpoint, body);
      completeSession(data);
    } catch (err) {
      setError(extractMessage(err, text('提交失败，请稍后再试。', 'Submission failed.')));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Box>
      <Typography variant="h5" fontWeight={700} gutterBottom>
        {text('患者账号登录 / 激活', 'Patient sign-in / activation')}
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
        {text(
          '身份证号仅用于安全核验与哈希索引，不保存明文；请设置至少 8 位的个人登录密码（不要使用身份证号后几位）。',
          'ID numbers are verified via keyed hash and never stored in plaintext. Please set an 8+ character password.',
        )}
      </Typography>

      <Tabs value={tab} onChange={(_, next: number) => { setTab(next); setError(''); setNotice(''); }} sx={{ mb: 2 }}>
        <Tab label={text('患者登录', 'Sign in')} />
        <Tab label={text('核验 / 创建账号', 'Verify / Create account')} />
      </Tabs>

      {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
      {notice && <Alert severity="info" sx={{ mb: 2 }}>{notice}</Alert>}

      {tab === 0 && (
        <Box component="form" onSubmit={handleLogin}>
          <Stack spacing={2}>
            <TextField required fullWidth label={text('身份证号', 'ID card number')} value={idCard}
              inputProps={{ maxLength: 18, autoComplete: 'off' }} onChange={e => setIdCard(e.target.value)} />
            <TextField required fullWidth type="password" label={text('登录密码', 'Password')} value={password}
              inputProps={{ autoComplete: 'current-password' }} onChange={e => setPassword(e.target.value)} />
            <Button type="submit" variant="contained" disabled={busy} fullWidth>
              {busy ? <CircularProgress size={20} color="inherit" /> : text('登录', 'Sign in')}
            </Button>
          </Stack>
        </Box>
      )}

      {tab === 1 && lookupStep !== 'archive_exists' && lookupStep !== 'not_found' && (
        <Box component="form" onSubmit={handleLookup}>
          <Stack spacing={2}>
            <TextField required fullWidth label={text('患者姓名', 'Full name')} value={name}
              onChange={e => setName(e.target.value)} />
            <TextField required fullWidth label={text('身份证号', 'ID card number')} value={idCard}
              inputProps={{ maxLength: 18, autoComplete: 'off' }} onChange={e => setIdCard(e.target.value)} />
            <Button type="submit" variant="contained" disabled={busy} fullWidth>
              {busy ? <CircularProgress size={20} color="inherit" /> : text('核验档案', 'Verify archive')}
            </Button>
            {lookupStep === 'has_account' && (
              <Button variant="outlined" onClick={() => { setTab(0); setLookupStep('idle'); }}>
                {text('去登录', 'Go to sign in')}
              </Button>
            )}
          </Stack>
        </Box>
      )}

      {tab === 1 && (lookupStep === 'archive_exists' || lookupStep === 'not_found') && (
        <Box component="form" onSubmit={handleActivateOrRegister}>
          <Stack spacing={2}>
            <Typography variant="body2">
              {text('姓名', 'Name')}: <strong>{matchedName || name}</strong>
            </Typography>
            {lookupStep === 'not_found' && (
              <TextField fullWidth label={text('手机号（选填）', 'Phone (optional)')} value={phone}
                inputProps={{ maxLength: 32 }} onChange={e => setPhone(e.target.value)} />
            )}
            <TextField required fullWidth type="password" label={text('设置登录密码（至少 8 位）', 'Set password (min 8 chars)')}
              value={password} inputProps={{ autoComplete: 'new-password' }} onChange={e => setPassword(e.target.value)} />
            <TextField required fullWidth type="password" label={text('确认密码', 'Confirm password')}
              value={confirmPassword} inputProps={{ autoComplete: 'new-password' }} onChange={e => setConfirmPassword(e.target.value)} />
            <Button type="submit" variant="contained" disabled={busy} fullWidth>
              {busy ? <CircularProgress size={20} color="inherit" /> : (
                lookupStep === 'archive_exists'
                  ? text('激活账号并进入', 'Activate & sign in')
                  : text('创建账号并同步档案', 'Create account & sync archive')
              )}
            </Button>
            <Button variant="text" disabled={busy} onClick={() => { setLookupStep('idle'); setPassword(''); setConfirmPassword(''); }}>
              {text('返回重新核验', 'Back to verification')}
            </Button>
          </Stack>
        </Box>
      )}

      <Box sx={{ mt: 3, textAlign: 'center' }}>
        <Button component={Link} to="/auth/login" size="small">
          {text('返回常规登录', 'Back to standard sign-in')}
        </Button>
      </Box>
    </Box>
  );
}
