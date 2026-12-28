import { visuallyHidden } from '@mui/utils';
import { WorkspaceHistory } from '../../components/Layout/useWorkspaceHistory';
import { useContext, useEffect, useLayoutEffect, useState } from 'react';
import {
  Alert, Box, Button, Chip, CircularProgress, InputAdornment, Paper, Stack,
  Table, TableBody, TableCell, TableContainer, TableHead, TableRow, TextField, Typography,
} from '@mui/material';
import { PersonSearchOutlined, PeopleOutline, QuizOutlined, DriveFileRenameOutline, EventNoteOutlined } from '@mui/icons-material';
import SearchIcon from '@mui/icons-material/Search';
import ArrowForwardIcon from '@mui/icons-material/ArrowForward';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useSelector } from 'react-redux';
import { usePatientDirectory } from '../../hooks/usePatientDirectory';
import { patientDomainErrorCopy } from '../../services/patientErrors';
import { PATIENT_LIST_PAGE_SIZE } from '../../services/patientList';
import type { RootState } from '../../store';
import { useInterface } from '../../interface/InterfaceProvider';

import type { PatientDirectoryContext } from '../../utils/clinicalNavigation';

function PatientDirectory({ role, actorId }: { role: string; actorId: string }) {
  const { text } = useInterface();
  const basePath = role === 'health_manager' ? '/app/health-manager' : '/app/doctor';
  const location = useLocation();
  const navigate = useNavigate();
  const visit = useContext(WorkspaceHistory)?.current;
  const saved = (location.state as { patientDirectory?: PatientDirectoryContext } | null)?.patientDirectory;
  const [restore] = useState(() => visit?.patientList ?? (saved?.actorId === actorId && saved.role === role ? saved : undefined));
  const [searchTerm, setSearchTerm] = useState(restore?.keyword ?? '');
  const [keyword, setKeyword] = useState(restore?.keyword ?? '');
  const [page, setPage] = useState(restore?.page ?? 0);
  const searchChanged = searchTerm.trim() !== keyword;
  const { data, loading, error, reload } = usePatientDirectory(role, actorId, keyword, page, PATIENT_LIST_PAGE_SIZE, !searchChanged);

  useLayoutEffect(() => {
    if (visit) visit.patientList = {
      keyword: searchTerm.trim(), page: searchChanged ? 0 : page,
      patientId: !searchChanged && restore?.keyword === keyword && restore.page === page ? restore.patientId : undefined,
    };
  }, [visit, keyword, page, restore, searchChanged, searchTerm]);

  useEffect(() => {
    if (!searchChanged) return;
    const timer = window.setTimeout(() => {
      setPage(0);
      setKeyword(searchTerm.trim());
    }, 250);
    return () => window.clearTimeout(timer);
  }, [searchTerm, searchChanged]);

  useEffect(() => {
    if (!data?.patients.some(patient => patient.id === restore?.patientId) || keyword !== restore?.keyword || page !== restore.page) return;
    const rows = Array.from(document.querySelectorAll<HTMLElement>('[data-directory-patient]'));
    rows.find(row => row.dataset.directoryPatient === restore.patientId && row.offsetParent)?.scrollIntoView({ block: 'nearest' });
  }, [data, keyword, page, restore]);

  const statusLabel = (status?: string) => status === 'active' ? text('启用', 'Active') : status || text('未记录', 'Not recorded');
  const genderLabel = (gender: string) => gender === 'male' ? text('男', 'Male') : gender === 'female' ? text('女', 'Female') : gender;
  const patients = data?.patients ?? [];
  const openPatient = (patientId: string, patientName: string) => {
    const context = { actorId, role, keyword, page, patientId, patientName };
    if (visit) visit.patientList = { keyword, page, patientId };
    navigate(`${basePath}/clinical?patientId=${encodeURIComponent(patientId)}`, { state: { patientDirectory: context } });
  };

  return <Stack spacing={2}>
    <Typography component="h1" sx={visuallyHidden}>{text('患者列表', 'Patient list')}</Typography>
    <Box component="form" onSubmit={event => {
      event.preventDefault();
      if (searchChanged) {
        setPage(0);
        setKeyword(searchTerm.trim());
      } else reload();
    }} sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, pt: 1.5 }}>
      <TextField label={text('搜索患者', 'Search patients')} placeholder={text('姓名、患者编号或诊断', 'Name, patient ID or diagnosis')}
        variant="outlined" size="small" value={searchTerm}
        onChange={event => setSearchTerm(event.target.value)}
        inputProps={{ maxLength: 100 }}
        InputProps={{ startAdornment: <InputAdornment position="start"><SearchIcon /></InputAdornment> }}
        sx={{ width: { xs: '100%', sm: 340 } }} />
      <Box component="nav" aria-label={text('跨患者管理', 'Across patients')} sx={{ display:'flex', flexWrap:'wrap', gap:0.5,
        alignItems:'stretch', minWidth:0, ml:{md:'auto'}, '& a':{minHeight:44, px:1, textAlign:'center'},
        '@container workspace (max-width: 34rem)':{width:'100%', '& a':{flex:'1 1 0',px:0.5, fontSize:'0.875rem'},
          '& .MuiButton-startIcon':{display:'none'}, '& a:last-child':{flexGrow:role === 'doctor' ? 1.5 : 1}},
        '@container workspace (max-width: 16rem)':{'& a':{flexBasis:'100%'}} }}>
        <Button variant="text" data-navigation component={Link} to={basePath + '/follow-ups'} startIcon={<EventNoteOutlined />}>{text('随访管理','Follow-ups')}</Button>
        <Button variant="text" data-navigation component={Link} to={basePath + '/form-fill'} startIcon={<QuizOutlined />}>{text('问卷填报','Questionnaire tasks')}</Button>
        {role === 'doctor' && <Button variant="text" data-navigation component={Link} to={basePath + '/documents'} startIcon={<DriveFileRenameOutline />}>
          {text('文档与知情同意','Documents and consent')}
        </Button>}
      </Box>
    </Box>

    {(loading || searchChanged) && <Box role="status" sx={{ p: 3, display: 'flex', alignItems: 'center', gap: 1 }}>
      <CircularProgress size={22} />{text('正在搜索患者…', 'Searching patients…')}
    </Box>}
    {Boolean(error) && <Alert severity="error" action={<Button color="inherit" onClick={reload}>{text('重试', 'Retry')}</Button>}>
      {patientDomainErrorCopy(error) ?? text('患者列表加载失败，请重试。', 'Could not load patients. Please retry.')}
    </Alert>}
    {data && !patients.length && !loading && !searchChanged && !error && <Paper role="status" variant="outlined" sx={{ textAlign:"center", py:5, px:2 }}>
      <Box sx={{display:"grid",placeItems:"center",width:64,height:64,mx:"auto",mb:2,borderRadius:"50%",bgcolor:"action.selected",color:"primary.main"}}>
        {keyword ? <PersonSearchOutlined fontSize="large" /> : <PeopleOutline fontSize="large" />}
      </Box>
      <Typography>
      {keyword ? text('没有找到可访问的患者。', 'No matching patients in your directory.')
        : text('当前账号还没有关联患者。', 'Your account has no assigned patients.')}
      </Typography>
      {keyword ? <Button variant="outlined" sx={{mt:2}} onClick={() => {setSearchTerm(''); setKeyword(''); setPage(0);}}>
        {text('清除搜索','Clear search')}</Button> : <Button variant="text" data-navigation component={Link} to={basePath} sx={{mt:2}}>{text('返回工作台','Back to workspace')}</Button>}
    </Paper>}
    {patients.length > 0 && <>
      <TableContainer component={Paper} variant="outlined" sx={{ display: { xs: 'none', md: 'block' } }}>
        <Table>
          <TableHead><TableRow>
            <TableCell>{text('患者姓名', 'Name')}</TableCell>
            <TableCell>{text('年龄', 'Age')}</TableCell>
            <TableCell>{text('性别', 'Gender')}</TableCell>
            <TableCell>{text('诊断', 'Diagnosis')}</TableCell>
            <TableCell>{text('状态', 'Status')}</TableCell>
            <TableCell align="right">{text('操作', 'Actions')}</TableCell>
          </TableRow></TableHead>
          <TableBody>{patients.map(patient => <TableRow key={patient.id} data-directory-patient={patient.id} hover>
            <TableCell component="th" scope="row">{patient.name}</TableCell>
            <TableCell>{patient.age ?? '—'}</TableCell>
            <TableCell>{genderLabel(patient.gender) || '—'}</TableCell>
            <TableCell>{patient.diagnosis || '—'}</TableCell>
            <TableCell><Chip label={statusLabel(patient.status)} size="small"
              color={patient.status === 'active' || patient.status === '在治疗' ? 'primary'
                : patient.status === '已完成' ? 'success' : patient.status === '随访中' ? 'info' : 'default'} /></TableCell>
            <TableCell align="right"><Button onClick={() => openPatient(patient.id, patient.name)} endIcon={<ArrowForwardIcon />}
              aria-label={text('打开患者工作区', 'Open patient workspace')}>
              {text('打开患者工作区', 'Open patient workspace')}
            </Button></TableCell>
          </TableRow>)}</TableBody>
        </Table>
      </TableContainer>
      <Stack sx={{ display: { xs: 'flex', md: 'none' } }} spacing={1}>
        {patients.map(patient => <Paper key={patient.id} data-directory-patient={patient.id} variant="outlined" sx={{ p: { xs: 1.5, sm: 2 } }}>
          <Stack direction="row" flexWrap="wrap" justifyContent="space-between" alignItems="center" gap={1}>
            <Typography component="h2" variant="subtitle1" fontWeight={700} sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>{patient.name}</Typography>
            <Chip label={statusLabel(patient.status)} size="small" />
          </Stack>
          <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>{[patient.diagnosis, patient.age != null ? text(`${patient.age} 岁`, `Age ${patient.age}`) : '', genderLabel(patient.gender)].filter(Boolean).join(' · ')}</Typography>
          <Button onClick={() => openPatient(patient.id, patient.name)} size="small" endIcon={<ArrowForwardIcon />} sx={{ mt: 0.5 }}>
            {text('打开患者工作区', 'Open patient workspace')}
          </Button>
        </Paper>)}
      </Stack>
    </>}
    {data && (page > 0 || data.hasMore) && <Stack direction="row" justifyContent="center" alignItems="center" spacing={1}>
      <Button variant="outlined" disabled={page === 0} onClick={() => setPage(current => current - 1)}>{text('上一页', 'Previous')}</Button>
      <Typography variant="body2" aria-live="polite">{text(`第 ${page + 1} 页`, `Page ${page + 1}`)}</Typography>
      <Button variant="outlined" disabled={!data.hasMore} onClick={() => setPage(current => current + 1)}>{text('下一页', 'Next')}</Button>
    </Stack>}
  </Stack>;
}

export default function PatientManagement() {
  const actor = useSelector((state: RootState) => state.auth.user);
  if (!actor || (actor.role !== 'doctor' && actor.role !== 'health_manager')) return null;
  return <PatientDirectory key={`${actor.role}:${actor.id}`} role={actor.role} actorId={actor.id} />;
}
