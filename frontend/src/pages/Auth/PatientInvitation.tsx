import { useCallback, useEffect, useRef, useState } from 'react';
import { useSelector } from 'react-redux';
import { Alert, Box, Button, LinearProgress, Paper, Stack, Typography } from '@mui/material';
import { Link, useSearchParams } from 'react-router-dom';
import { isAxiosError } from 'axios';
import { useInterface } from '../../interface/InterfaceProvider';
import { useAsyncResource } from '../../hooks/useAsyncResource';
import type { RootState } from '../../store';
import httpClient from '../../services/httpClient';
import { formatAppDate } from '../../utils/dateTime';

const key = 'rehab.pendingInvitation';
const valid = (code: string) => /^[a-zA-Z0-9_-]{32}$/.test(code);
export function invitationReturn() {
  try {
    const item = JSON.parse(sessionStorage.getItem(key) || 'null');
    if (item && typeof item.code === 'string' && valid(item.code) && item.until > Date.now()) return item.code;
  } catch { /* storage may be blocked */ }
  return '';
}
function failure(error: unknown) {
  const status = isAxiosError(error) ? error.response?.status : null;
  if (status === 410 || status === 422) return 'expired';
  if (status === 403 || status === 409) return 'review';
  return 'unavailable';
}

type Invitation = { project_id:number; project_name:string; inviter_name:string; role:'doctor'|'health_manager' };
type Badge = Invitation & { image:string; expires_at:string };
type RecordItem = { title:string; purpose:string; submitted_at?:string; confirmed_at:string };
const date = (value:string) => formatAppDate(value, 'minute', {assumeUtc:true, invalid:'—'});

export function PatientInvitation() {
  const [params] = useSearchParams();
  const code = params.getAll('code').length === 1 ? params.get('code') || '' : '';
  const {user,identityState,mode,loginUrl,registrationUrl} = useSelector((s:RootState) => s.auth);
  const { text } = useInterface();
  const [result,setResult] = useState('');
  const [receipt,setReceipt] = useState('');
  const pending = useRef<AbortController | undefined>(undefined);
  const preview = useAsyncResource(useCallback(async (signal:AbortSignal) => {
    const {data} = await httpClient.get<Invitation>('/auth/invitations/preview',{params:{code},signal});
    if (!data?.project_name || !data.inviter_name || !['doctor','health_manager'].includes(data.role)) throw Error();
    return data;
  },[code]),valid(code) && mode === 'oidc');
  useEffect(() => {
    try { sessionStorage.removeItem(key); } catch { /* optional */ }
    setResult(''); setReceipt('');
    return () => { pending.current?.abort(); pending.current = undefined; };
  },[code,user?.id,identityState]);
  const authenticate = (target:string) => {
    try {
      sessionStorage.setItem(key, JSON.stringify({code,until:Date.now()+30*60*1000}));
      window.location.assign(target);
    } catch { setResult('storage'); }
  };
  const confirm = async () => {
    if (pending.current || !preview.data) return;
    const request = new AbortController();
    pending.current = request;
    setResult('loading');
    try {
      const applying = identityState === 'pending_binding';
      const {data} = await httpClient.post('/auth/invitations/' + (applying ? 'apply' : 'check'), {code}, {signal:request.signal});
      if (request.signal.aborted) return;
      if (applying && data?.status === 'pending' && /^[0-9a-f]{24}$/.test(data.id)) {
        setReceipt(data.id); setResult('pending');
      } else if (!applying && data?.status === 'linked') setResult('linked');
      else setResult('unavailable');
    } catch (error) { if (!request.signal.aborted) setResult(failure(error)); }
    finally { if (pending.current === request) pending.current = undefined; }
  };
  const info = preview.data;
  const state = !valid(code) ? 'expired' : mode !== 'oidc' ? 'unavailable' : preview.error ? failure(preview.error) : result;
  const review = state === 'review' || (user && user.role !== 'patient');
  return <Box sx={{p:2, minHeight:'100dvh', bgcolor:'background.default'}}>
    <Paper component="main" sx={{maxWidth:460,mx:'auto',mt:{xs:2,sm:7},p:{xs:2,sm:3},overflowWrap:'anywhere'}}>
      <Stack spacing={2}>
        <Typography component="h1" variant="h5">{text('确认康复邀请','Confirm rehabilitation invitation')}</Typography>
        {preview.loading && <LinearProgress />}
        {info && state !== 'expired' && <>
          <Typography variant="h6">{info.project_name} · {text('项目 ','Project ')}{info.project_id}</Typography>
          <Typography>{text('邀请人 ','Invited by ')}{info.inviter_name} · {info.role === 'doctor' ? text('医生','Doctor') : text('康复治疗师','Therapist')}</Typography>
        </>}
        {state === 'expired' ? <Alert severity="warning">{text('邀请二维码无效或已失效，请联系邀请人重新获取。','Invalid or expired code. Ask for a new invitation.')}</Alert>
          : state === 'unavailable' ? <Alert severity="warning" action={<Button onClick={() => {setResult('');preview.reload();}}>{text('重试','Retry')}</Button>}>
            {text('暂时无法核实项目或申请状态，请稍后重试。','Unable to verify the project or request. Try again.')}</Alert>
          : review ? <Alert severity="warning">{text('信息待核验。请确认使用患者本人的 MedVault 账号，并联系邀请人核对项目和档案。','Verification needed. Check your own MedVault patient account and contact the inviter.')}</Alert>
          : state === 'pending' ? <Alert severity="info">{text('信息待核验。请向邀请人出示申请编号，审核通过后重新登录。','Verification pending. Show the request ID to your inviter and sign in again after review.')}<br/>{receipt}</Alert>
          : state === 'linked' ? <><Alert severity="success">{text('已核实本人档案。','Your record is verified.')}</Alert>
            <Button variant="contained" component={Link} to="/app/patient/main-dashboard">{text('进入患者首页','Go to patient home')}</Button></>
          : info && (user || identityState === 'pending_binding' ? <>
            <Typography>{user ? text('将核对当前账号的本人档案，不更改已有关系。','Check your existing record without changing any links.')
              : text('确认后提交患者接入申请。请通过项目团队核验身份，未核验前无法查看历史记录。','Request patient access. The project team must verify your identity before you can view records.')}</Typography>
            <Button variant="contained" disabled={state === 'loading'} onClick={confirm}>{user ? text('核对本人档案','Check my record') : text('确认并申请关联','Request access')}</Button>
          </> : <>
            <Typography>{text('请用患者本人的 MedVault 账号继续。已有账号无需重复注册。','Continue with your own MedVault account. Register only if you are new.')}</Typography>
            {loginUrl && <Button variant="contained" onClick={() => authenticate(loginUrl)}>{text('使用 MedVault 账号登录','Sign in with MedVault')}</Button>}
            {registrationUrl && <Button variant="outlined" onClick={() => authenticate(registrationUrl)}>{text('注册 MedVault 账号','Register with MedVault')}</Button>}
            {result === 'storage' && <Alert severity="warning">{text('请允许浏览器保存登录进度，或登录后重新扫码。','Allow storage or scan again after login.')}</Alert>}
          </>)}
        <Button disabled={state === 'loading'} component={Link} to={user ? '/app/profile' : '/auth/login'}>{text('返回','Back')}</Button>
      </Stack>
    </Paper>
  </Box>;
}

export function InvitationBadge() {
  const {text} = useInterface();
  const [badge,setBadge] = useState<Badge>();
  const [status,setStatus] = useState('');
  const active = useRef<AbortController | undefined>(undefined);
  const qr = useRef<HTMLImageElement>(null);
  useEffect(() => {
    if (badge) qr.current?.scrollIntoView({block:'center'});
  }, [badge]);
  useEffect(() => () => active.current?.abort(),[]);
  const generate = async () => {
    if (active.current) return;
    const request = new AbortController();
    active.current = request;
    setStatus('loading'); setBadge(undefined);
    try {
      const {data} = await httpClient.post<Badge>('/auth/invitations',{}, {signal:request.signal});
      if (!data?.image?.startsWith('data:image/png;base64,') || !data.project_name || !data.expires_at) throw Error();
      setBadge(data); setStatus('');
    } catch (error) { if (!request.signal.aborted) setStatus(failure(error)); }
    finally { active.current = undefined; }
  };
  return <Paper sx={{mt:2,p:2,overflowWrap:'anywhere'}}>
    <Stack spacing={1} alignItems="center">
      <Typography component="h2" variant="h6">{text('邀请患者','Invite a patient')}</Typography>
      <Typography variant="body2">{text('二维码有效期为 24 小时。重新生成后，旧码失效。','Valid for 24 hours. A new code replaces the old one.')}</Typography>
      {badge && <>
        <Typography>{badge.project_name} · {badge.inviter_name}</Typography>
        <Box component="img" ref={qr} src={badge.image} alt={text('患者邀请二维码','Patient invitation QR code')} sx={{width:240,maxWidth:'100%',height:'auto',aspectRatio:'1'}} />
        <Typography variant="body2">{text('有效至 ','Expires ')}{date(badge.expires_at)}</Typography>
      </>}
      {status && status !== 'loading' && <Alert severity="warning">{status === 'unavailable'
        ? text('无法核对 MedVault 项目，请稍后重试。','Could not verify the project. Please retry.')
        : text('请联系管理员核对当前项目成员身份和授权。','Ask an administrator to check project membership and access.')}</Alert>}
      <Button variant="outlined" disabled={status === 'loading'} onClick={generate}>{badge ? text('重新生成','Replace code') : text('生成邀请二维码','Generate invitation QR code')}</Button>
    </Stack>
  </Paper>;
}

export function MyAssessments() {
  const { text } = useInterface();
  const [open,setOpen] = useState(false);
  const [skip,setSkip] = useState(0);
  const page = useAsyncResource(useCallback(async (signal:AbortSignal) => {
    const {data} = await httpClient.get<{items:RecordItem[];more:boolean}>('/auth/my-assessments',{params:{skip},signal});
    if (!Array.isArray(data?.items) || typeof data.more !== 'boolean') throw Error();
    return data;
  },[skip]),open);
  return <Paper sx={{mt:2,p:1.5}}>
    <Button fullWidth aria-expanded={open} onClick={() => {setSkip(0);setOpen(!open);}}>{text('我的评估记录','My assessments')}</Button>
    {open && <Stack spacing={1} sx={{overflowWrap:'anywhere'}}>
      {page.loading && <LinearProgress />}
      {!!page.error && <Alert severity="warning" action={<Button onClick={page.reload}>{text('重试','Retry')}</Button>}>{failure(page.error)==='review'
        ? text('信息待核验，请联系项目团队核对本人档案。','Ask your project team to verify your record.')
        : text('暂时无法读取评估记录。','Assessments unavailable.')}</Alert>}
      {page.data?.items.map((row,i) => <Box key={i} sx={{p:1}}>
        <Typography>{row.title || text('评估表','Assessment')} · {row.purpose === 'initial_assessment' ? text('初评','Initial') : text('复评','Reassessment')}</Typography>
        <Typography variant="body2">{text('核实时间 ','Verified ')}{date(row.confirmed_at)}</Typography>
      </Box>)}
      {page.data && !page.data.items.length && <Typography>{text('暂无可展示的评估记录。','No assessments to show.')}</Typography>}
      <Stack direction="row" justifyContent="space-between">
        {skip > 0 && <Button onClick={() => setSkip(skip-10)}>{text('上一页','Previous')}</Button>}
        {page.data?.more && <Button onClick={() => setSkip(skip+10)}>{text('下一页','Next')}</Button>}
      </Stack>
    </Stack>}
  </Paper>;
}
