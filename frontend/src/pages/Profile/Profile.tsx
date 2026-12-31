import { InvitationBadge, MyAssessments } from '../Auth/PatientInvitation';
import ProfileCollections from './ProfileCollections';
import HelpPage from './HelpPage';
import { usePageBack } from '../../components/Layout/useWorkspaceHistory';
import LanguageSwitch from '../../interface/LanguageSwitch';
import { Link, useOutletContext, useSearchParams } from 'react-router-dom';
import { CLINICAL_SECTIONS, PATIENT_PROFILE_SECTIONS } from '../../config/appRoutes';
import { HelpOutline, ChevronRight, ManageAccountsOutlined, TuneOutlined, ArrowBackOutlined } from '@mui/icons-material';
import ProfileMenu from "../../components/Layout/ProfileMenu";
import AppearancePanel, { useAppearanceGuard } from '../../interface/AppearancePanel';
import AccountCenter from './AccountCenter';
import { useInterface } from '../../interface/InterfaceProvider';
import { useEffect, useState } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import {
  Alert, Avatar, Box, Button, Container, Dialog, DialogActions, DialogContent,
  DialogTitle, Divider, Grid, Paper, TextField, Typography,
} from '@mui/material';
import { CloudUpload, Edit, Key } from '@mui/icons-material';
import type { AppDispatch, RootState } from '../../store';
import { clearLegacyCredentials, redirectToLogin } from '../../services/authSession';
import { replaceUser, updateUserProfile } from '../../store/slices/authSlice';
import httpClient from '../../services/httpClient';

const roleNames: Record<string, string> = {
  patient: '患者', doctor: '医生', health_manager: '康复治疗师', admin: '管理员',
};

const Profile = () => {
  const { label: uiLabel, text } = useInterface();
  const { onLogout, profileHeader } = useOutletContext<{ onLogout: () => void; profileHeader: boolean } | null>() ?? {};
  const [params, setParams] = useSearchParams();
  const { returnTo } = usePageBack();
  const details = params.get('view') === 'account';
  useEffect(() => {
    if (details) document.getElementById('profile-details')?.focus();
  }, [details]);
  const guard = useAppearanceGuard();
  const dispatch = useDispatch<AppDispatch>();
  const user = useSelector((state: RootState) => state.auth.user);
  const mode = useSelector((state: RootState) => state.auth.mode);
  const canChangePassword = mode === 'legacy' && user?.local_password === true;
  const [editing, setEditing] = useState(false);
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [bio, setBio] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [avatarUrl, setAvatarUrl] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    httpClient.get('/users/me', { signal: controller.signal }).then(({ data }) => {
      if (!controller.signal.aborted && data?.id && data.id === user?.id && data.role) dispatch(replaceUser(data));
    }).catch(() => undefined);
    return () => controller.abort();
  }, [dispatch, user?.id]);

  useEffect(() => {
    if (!user) return;
    setName(user.name || '');
    setPhone(user.phone || '');
    setBio(user.bio || '');
    if (!user.has_avatar) return;
    let address = '';
    httpClient.get('/users/me/avatar', { responseType: 'blob' }).then(({ data }) => {
      address = URL.createObjectURL(data);
      setAvatarUrl(address);
    }).catch(() => undefined);
    return () => { if (address) URL.revokeObjectURL(address); };
  }, [user]);

  const saveProfile = async () => {
    setError('');
    const result = await dispatch(updateUserProfile({ name: name.trim(), phone: phone.trim(), bio: bio.trim() }));
    if (updateUserProfile.fulfilled.match(result)) {
      setEditing(false);
      setMessage('资料已保存。邮箱和角色仍由账号来源管理。');
    } else {
      setError('资料没有保存。');
    }
  };

  const savePassword = async () => {
    setError('');
    try {
      await httpClient.post('/users/me/password', { current_password: currentPassword, new_password: newPassword });
      setPasswordOpen(false);
      setCurrentPassword('');
      setNewPassword('');
      clearLegacyCredentials();
      redirectToLogin();
    } catch (err: any) {
      const detail = err?.response?.data?.detail;
      setError(typeof detail === 'string' ? detail : detail?.message || '密码没有修改。统一登录账号的密码仍在问卷系统里。');
    }
  };

  const uploadAvatar = async (file?: File) => {
    if (!file) return;
    const form = new FormData();
    form.set('file', file);
    try {
      await httpClient.post('/users/me/avatar', form);
      const { data } = await httpClient.get('/users/me/avatar', { responseType: 'blob' });
      const nextUrl = URL.createObjectURL(data);
      setAvatarUrl(prev => {
        if (prev) URL.revokeObjectURL(prev);
        return nextUrl;
      });
      setMessage('头像已保存。');
    } catch {
      setError('头像没有保存。请使用 512KB 以内的 JPG 或 PNG。');
    }
  };

  if (!user) {
    return <Container maxWidth="lg" sx={{ mt: 4 }}><Alert severity="warning">当前没有已验证的账号资料，请重新登录后查看。</Alert></Container>;
  }

  if (params.get('view') === 'help') return <HelpPage onBack={profileHeader ? undefined : () => returnTo('/app/profile')} />;
  const { role } = user;
  const staff = role === 'doctor' || role === 'health_manager';
  const personal = staff || user.role === 'patient';
  if (!details) return (
    <Container maxWidth={false} disableGutters sx={{ mb: 4 }}>
      <Paper sx={{ display:"flex", gap:1.5, flexWrap:"wrap", alignItems:"center", p:2 }}>
        <Avatar src={avatarUrl} sx={{ width:{xs:40,sm:52}, height:{xs:40,sm:52} }}>{user.name?.trim().slice(0,1)}</Avatar>
        <Box sx={{ flex:'1 1 5.25rem', minWidth:0, overflowWrap:"anywhere" }}>
          <Typography variant="h6" component="h1">{user.name || uiLabel("我的")}</Typography>
          <Typography variant="body2" color="text.secondary">{uiLabel(roleNames[user.role] || user.role)}</Typography>
        </Box>
        <Button startIcon={<ManageAccountsOutlined />} sx={{ px:1, minHeight:44, ml:'auto' }} onClick={() => setParams({ view: 'account' })}>{uiLabel("个人资料")}</Button>
      </Paper>
      {mode === 'oidc' && staff && <InvitationBadge key={user.id} />}
      {mode === 'oidc' && role === 'patient' && <MyAssessments key={user.id} />}
      {personal && <ProfileCollections sections={staff ? CLINICAL_SECTIONS[role].profile : PATIENT_PROFILE_SECTIONS} staff={staff} />}
      {personal ? <Paper sx={{ mt:2, p:1 }}>
        {[
          { name:text('个人设置','Personal settings'), path:'/app/settings', icon:<TuneOutlined /> },
          { name:text('使用帮助','Help'), path:'/app/profile?view=help', icon:<HelpOutline /> },
        ].map(({name,path,icon}) => <Button variant="text" data-navigation key={path} fullWidth component={Link} to={path}
          sx={{ justifyContent:'flex-start', gap:1.5, p:1.5,borderRadius:0,'& + &':{borderTop:1,borderColor:'divider'}, color:'text.primary', textAlign:'left',
            '&:focus-visible':{outline:'2px solid',outlineColor:'primary.main'}, '&:active':{bgcolor:'action.selected'} }}>
          <Box sx={{ display:'grid', placeItems:'center', width:42, height:42, borderRadius:'var(--radius-control)', color:'primary.main', bgcolor:'action.selected' }}>{icon}</Box>
          <Box sx={{flex:1}}>{name}</Box><ChevronRight color="action" />
        </Button>)}
      </Paper> : <><Button startIcon={<HelpOutline />} component={Link} to="/app/profile?view=help">{text('使用帮助','Help')}</Button><ProfileMenu role={user.role} /></>}
      <Paper sx={{ display: { xs: 'flex', md: 'none' }, mt: 2, px: 2, py: 1, alignItems: 'center', flexWrap: 'wrap', justifyContent: 'space-between' }}>
        <LanguageSwitch />
        {onLogout && <Button variant="text" color="error" onClick={onLogout} sx={{ minHeight: 44 }}>{text('退出登录', 'Sign out')}</Button>}
      </Paper>
    </Container>
  );

  return (
    <Container maxWidth="lg" disableGutters sx={{ mb: 4 }}>
      {!profileHeader && <>
        <Button startIcon={<ArrowBackOutlined />} onClick={() => returnTo('/app/profile')}>{uiLabel('我的')}</Button>
        <Typography variant="h4" component="h1" id="profile-details" tabIndex={-1} sx={{ scrollMarginTop:"calc(var(--top-bar, 64px) + 16px)" }} gutterBottom>{uiLabel("个人资料")}</Typography>
      </>}
      {message && <Alert severity="success" sx={{ mb: 2 }} onClose={() => setMessage('')}>{message}</Alert>}
      {error && <Alert severity="error" sx={{ mb: 2 }} onClose={() => setError('')}>{error}</Alert>}
      <Grid container spacing={3}>
        <Grid item xs={12} md={4}>
          <Paper sx={{ p: 3, textAlign: 'center' }}>
            <Avatar src={avatarUrl} alt={user.name} sx={{ width: 150, height: 150, mb: 2, mx: 'auto' }}>{user.name?.trim().slice(0, 1)}</Avatar>
            <Button component="label" startIcon={<CloudUpload />}>{uiLabel("修改头像")}
              <input hidden accept="image/jpeg,image/png" type="file" onChange={event => uploadAvatar(event.target.files?.[0])} />
            </Button>
            <Typography variant="h5" gutterBottom>{user.name}</Typography>
            <Typography color="text.secondary">{roleNames[user.role] || user.role}</Typography>
            <Divider sx={{ my: 2 }} />
            <Typography variant="body2" gutterBottom><strong>邮箱：</strong>{user.email}</Typography>
            {canChangePassword && <Button variant="outlined" startIcon={<Key />} fullWidth sx={{ mt: 2 }} onClick={() => setPasswordOpen(true)}>{uiLabel("修改密码")}</Button>}
          </Paper>
        </Grid>
        <Grid item xs={12} md={8}>
          <Paper sx={{ p: 3 }}>
            <Box display="flex" justifyContent="space-between" alignItems="center" mb={3}>
              <Typography variant="h6">{uiLabel("个人资料")}</Typography>
              <Button variant="outlined" startIcon={<Edit />} onClick={() => setEditing(true)}>{uiLabel("编辑资料")}</Button>
            </Box>
            <Grid container spacing={2}>
              <Grid item xs={12} sm={6}><TextField fullWidth label={uiLabel("姓名")} value={user.name} InputProps={{ readOnly: true }} /></Grid>
              <Grid item xs={12} sm={6}><TextField fullWidth label={uiLabel("邮箱")} value={user.email} InputProps={{ readOnly: true }} /></Grid>
              <Grid item xs={12} sm={6}><TextField fullWidth label={uiLabel("电话")} value={user.phone || '未提供'} InputProps={{ readOnly: true }} /></Grid>
              <Grid item xs={12}><TextField fullWidth label={uiLabel("个人简介")} value={user.bio || '未提供'} InputProps={{ readOnly: true }} multiline rows={4} /></Grid>
            </Grid>
          </Paper>
          <Paper sx={{ p: { xs: 1.5, sm: 3 }, mt: 3 }}>
            <AppearancePanel key={user.id} guard={guard} />
          </Paper>
          {guard.prompt}
        </Grid>
      </Grid>
      <AccountCenter key={user.id} oneid={mode === 'oidc'} patient={user.role === 'patient'} />
      <Dialog open={editing} onClose={() => setEditing(false)} fullWidth>
        <DialogTitle>{uiLabel("编辑资料")}</DialogTitle>
        <DialogContent dividers>
          <TextField fullWidth margin="normal" label={uiLabel("姓名")} value={name} onChange={event => setName(event.target.value)} />
          <TextField fullWidth margin="normal" label={uiLabel("电话")} value={phone} onChange={event => setPhone(event.target.value)} />
          <TextField fullWidth margin="normal" label={uiLabel("个人简介")} value={bio} onChange={event => setBio(event.target.value)} multiline rows={4} />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setEditing(false)}>{uiLabel("取消")}</Button>
          <Button variant="contained" disabled={!name.trim()} onClick={saveProfile}>{uiLabel("保存")}</Button>
        </DialogActions>
      </Dialog>
      <Dialog open={canChangePassword && passwordOpen} onClose={() => setPasswordOpen(false)} fullWidth>
        <DialogTitle>{uiLabel("修改密码")}</DialogTitle>
        <DialogContent dividers>
          <Alert severity="info" sx={{ mt: 1 }}>修改本地密码后，所有设备都需要重新登录。MedVault 密码不受影响。</Alert>
          <TextField fullWidth margin="normal" type="password" label="当前密码" value={currentPassword} onChange={event => setCurrentPassword(event.target.value)} />
          <TextField fullWidth margin="normal" type="password" label="新密码" value={newPassword} onChange={event => setNewPassword(event.target.value)} />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setPasswordOpen(false)}>{uiLabel("取消")}</Button>
          <Button variant="contained" disabled={currentPassword.length < 1 || newPassword.length < 8} onClick={savePassword}>{uiLabel("保存")}</Button>
        </DialogActions>
      </Dialog>
    </Container>
  );
};

export default Profile;
