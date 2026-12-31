import PatientListScope from '../../components/common/PatientListScope';
import React from 'react';
import PatientSelect from '../../components/common/PatientSelect';
import WorkspaceHeading from '../../components/common/WorkspaceHeading';
import { useSelector } from 'react-redux';
import type { RootState } from '../../store';
import { useLocation, useSearchParams } from 'react-router-dom';
import {
  Alert, Box, Button, Chip, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle,
  IconButton, InputAdornment, MenuItem, Paper, Stack, Table, TableBody, TableCell, TableContainer,
  Tab, Tabs, TableHead, TableRow, TextField, Typography, useMediaQuery, useTheme,
} from '@mui/material';
import SearchIcon from '@mui/icons-material/Search';
import VisibilityIcon from '@mui/icons-material/Visibility';
import DownloadIcon from '@mui/icons-material/Download';
import AddIcon from '@mui/icons-material/Add';
import api from '../../services/api';
import { useInterface } from '../../interface/InterfaceProvider';

import { ProjectLabel, type ProjectFields } from '../Patient/ProjectConsent';

interface PatientOption { id: string; name: string }
interface ConsentTemplate extends ProjectFields { id: string; title: string; body: string }
interface ConsentDocument extends ProjectFields {
  id: string; patient_id: string; patient_name: string; title: string; body?: string;
  status: 'pending' | 'signed' | 'declined'; signed_name: string; signed_at?: string | null;
}
const statusLabels: Record<ConsentDocument['status'], string> = {
  pending: '待患者回应', signed: '已同意', declined: '已拒绝',
};
function errorMessage(error: any, fallback: string): string {
  const detail = error?.response?.data?.detail;
  if (typeof detail === 'string') return detail;
  const messages: Record<string, string> = {
    PATIENT_NOT_ASSIGNED: '该患者当前不在你的管理范围内，请刷新患者列表。',
    PATIENT_NOT_FOUND: '患者档案不存在或当前不可用。',
    CONSENT_ALREADY_ISSUED: '该患者已收到此版本，请核对现有记录。',
    CONSENT_PROJECT_MISMATCH: '患者档案与当前项目或中心不匹配，请核验关联。',
    CONSENT_PROJECT_UNAVAILABLE: '无法核实当前项目权限，请刷新后重试。',
    CONSENT_VERSION_CHANGED: '模板已更新，请刷新后重新选择。',
    INVALID_TEMPLATE: '请填写标题和正文，正文不能超过 20000 个字符。',
    TEMPLATE_NOT_FOUND: '所选模板已不可用，请刷新后重新选择。',
  };
  return messages[detail?.code] || fallback;
}

function InformedConsent() {
  const { text } = useInterface();
  return <PatientListScope clearLabel={text('查看我发起的文档','My requests')}>
    {patient => <ConsentWorkspace patient={patient} />}
  </PatientListScope>;
}

function ConsentWorkspace({ patient }: { patient?: PatientOption }) {
  const { text } = useInterface();
  const theme = useTheme();
  const isCompact = useMediaQuery(theme.breakpoints.down('md'));
  const [documents, setDocuments] = React.useState<ConsentDocument[]>([]);
  const [templates, setTemplates] = React.useState<ConsentTemplate[]>([]);
  const actor = useSelector((state: RootState) => state.auth.user);
  const [loading, setLoading] = React.useState(true);
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState('');
  const [notice, setNotice] = React.useState('');
  const location = useLocation();
  const [query, setQuery] = useSearchParams();
  const requested = query.get('view') || '';
  const view = ['send','templates','pending','responded','all'].includes(requested) ? requested : (location.pathname.endsWith('/informed-consent') ? 'send' : 'pending');
  const setView = (next: string) => setQuery(patient ? { patientId:patient.id, view:next } : { view:next });
  const listVisible = ['pending', 'responded', 'all'].includes(view);
  const [search, setSearch] = React.useState('');
  const [templateTitle, setTemplateTitle] = React.useState('');
  const [templateBody, setTemplateBody] = React.useState('');
  const [selectedTemplate, setSelectedTemplate] = React.useState('');
  const [choice, setSelectedPatient] = React.useState<PatientOption | null>(null);
  const selectedPatient = patient ?? choice;
  const [selectedDocument, setSelectedDocument] = React.useState<ConsentDocument | null>(null);
  const [documentLoading, setDocumentLoading] = React.useState(false);

  const load = React.useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [documentResponse, templateResponse] = await Promise.all([
        patient ? api.get('/consent/documents', {params:{patient_id:patient.id}}) : api.get('/doctors/informed-consents'),
        api.get('/consent/templates'),
      ]);
      const rows = patient ? documentResponse.data?.documents : documentResponse.data;
      if (!Array.isArray(rows) || !Array.isArray(templateResponse.data?.templates)) throw new Error('知情同意接口返回的数据格式异常，请刷新重试。');
      setDocuments(rows);
      setTemplates(templateResponse.data.templates);
      if (templateResponse.data.project_unavailable) setError('项目授权尚未核实，当前仅显示本地模板。');
    } catch (failure) {
      setError(errorMessage(failure, '加载知情同意、模板或授权患者失败。'));
    } finally { setLoading(false); }
  }, [patient]);
  React.useEffect(() => { void load(); }, [load]);

  const filtered = documents.filter((document) => {
    if (patient && document.patient_id !== patient.id) return false;
    if ((view === 'pending' && document.status !== 'pending') || (view === 'responded' && document.status === 'pending')) return false;
    const keyword = search.trim().toLocaleLowerCase();
    return !keyword || [document.patient_name, document.patient_id, document.title, statusLabels[document.status]]
      .some((value) => value?.toLocaleLowerCase().includes(keyword));
  });

  const createTemplate = async () => {
    setSaving(true); setError(''); setNotice('');
    try {
      const { data } = await api.post('/consent/templates', { title: templateTitle.trim(), body: templateBody.trim() });
      if (!data?.id) throw new Error('模板保存结果未确认，请刷新检查。');
      setTemplateTitle(''); setTemplateBody('');
      await load(); setSelectedTemplate(data.id); setView('send'); setNotice('同意书模板已保存。');
    } catch (failure) { setError(errorMessage(failure, '保存模板失败，请检查内容后重试。')); }
    finally { setSaving(false); }
  };

  const mounted = React.useRef(true);
  React.useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const issueDocument = async () => {
    if (!selectedPatient || !selectedTemplate || saving) return;
    setSaving(true); setError(''); setNotice('');
    try {
      const { data } = await api.post('/consent/documents', { template_id: selectedTemplate, patient_id: selectedPatient.id });
      if (!mounted.current) return;
      if (!data?.id || data.patient_id !== selectedPatient.id || data.status !== 'pending') throw new Error('invalid receipt');
      setSelectedPatient(null);
      setSearch('');
      await load();
      if (mounted.current) {
        setView('pending');
        setNotice(text('知情同意已发给患者。','Consent request sent.'));
      }
    } catch (failure) {
      setError(errorMessage(failure, text('发出结果未确认，请先核对待签署列表。','Check pending requests before sending again.')));
    } finally {
      setSelectedTemplate('');
      setSaving(false);
    }
  };

  const openDocument = async (document: ConsentDocument) => {
    setDocumentLoading(true); setError('');
    try {
      const { data } = await api.get(`/consent/documents/${encodeURIComponent(document.id)}`);
      if (data?.id !== document.id || typeof data.body !== 'string') throw new Error('invalid document');
      if (patient && data.patient_id !== patient.id) throw new Error('患者不匹配');
      setSelectedDocument({ ...document, ...data });
    } catch (failure) { setError(errorMessage(failure, '无法读取这份知情同意。')); }
    finally { setDocumentLoading(false); }
  };

  const downloadDocument = async (document: ConsentDocument) => {
    setError('');
    try {
      const { data } = await api.get(`/consent/documents/${encodeURIComponent(document.id)}/text`, { responseType: 'blob' });
      const url = URL.createObjectURL(data);
      const anchor = window.document.createElement('a');
      anchor.href = url; anchor.download = `${document.title}.txt`; anchor.click(); URL.revokeObjectURL(url);
    } catch (failure) { setError(errorMessage(failure, '下载知情同意失败。')); }
  };

  return <Box>
    <WorkspaceHeading title={text('知情同意书管理', 'Informed Consent')} />
    {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
    {notice && <Alert severity="success" sx={{ mb: 2 }}>{notice}</Alert>}
    <Box sx={{display:'flex', flexWrap:'wrap', columnGap:{xs:2, sm:4}, rowGap:1.5, mb:2, borderBottom:1, borderColor:'divider'}}>
      <Box sx={{minWidth:0, maxWidth:'100%'}}>
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 0.25 }}>{text('浏览记录','Browse records')}</Typography>
        <Tabs value={listVisible ? view : false} onChange={(_, next) => setView(next)} variant="scrollable" scrollButtons="auto" allowScrollButtonsMobile aria-label={text('知情同意记录','Consent records')}>
          <Tab value="pending" label={text('待签署','Pending')} /><Tab value="responded" label={text('已回应','Responded')} />
          <Tab value="all" label={text('全部记录','All records')} />
        </Tabs>
      </Box>
      <Box sx={{minWidth:0, maxWidth:'100%'}}>
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 0.25 }}>{text('发起与准备','Requests and preparation')}</Typography>
        <Tabs value={!listVisible ? view : false} onChange={(_, next) => setView(next)} variant="scrollable" scrollButtons="auto" allowScrollButtonsMobile aria-label={text('发起与模板','Requests and templates')}>
          <Tab value="send" label={text('发给患者','Send request')} /><Tab value="templates" label={text('模板','Templates')} />
        </Tabs>
      </Box>
    </Box>
    <Stack spacing={2} sx={{ mb: 2 }}>
      {view === 'templates' && <Paper variant="outlined" sx={{ p: { xs: 1.5, sm: 2.5 } }}><Stack spacing={1.5}>
        {templates.map(template => <Typography key={template.id}>{template.title}<ProjectLabel row={template}/></Typography>)}
        <Typography variant="h6">{text('新建模板', 'Create a template')}</Typography>
        <TextField label={text('模板标题', 'Template title')} value={templateTitle} disabled={saving} inputProps={{ maxLength: 120 }}
          onChange={(event) => setTemplateTitle(event.target.value)} />
        <TextField label={text('同意书正文', 'Consent text')} value={templateBody} disabled={saving} multiline minRows={5}
          inputProps={{ maxLength: 20000 }} onChange={(event) => setTemplateBody(event.target.value)} />
        <Box><Button startIcon={<AddIcon />} variant="outlined" disabled={saving || !templateTitle.trim() || !templateBody.trim()}
          onClick={() => void createTemplate()}>{text('保存模板', 'Save template')}</Button></Box>
      </Stack></Paper>}
      {view === 'send' && <Paper variant="outlined" sx={{ p: { xs: 1.5, sm: 2.5 } }}><Stack spacing={1.5}>
        <Typography variant="h6">{text('发给患者', 'Send to a patient')}</Typography>
        {loading ? <CircularProgress size={22} /> : <>
          <TextField select disabled={saving} label={text('选择模板', 'Select a template')} value={selectedTemplate} onChange={(event) => setSelectedTemplate(event.target.value)}>
            {templates.map((template) => <MenuItem key={template.id} value={template.id}>{template.title}{template.version && ' · '+template.version}</MenuItem>)}
          </TextField>
          {templates.filter(t=>t.id===selectedTemplate && t.version).map(t=><Box key={t.id}>
            <ProjectLabel row={t}/>
            <Typography variant="body2" sx={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{t.body}</Typography>
          </Box>)}
          {actor && !patient && <PatientSelect disabled={saving} role={actor.role} actorId={actor.id} value={selectedPatient || undefined}
            label={text('选择已授权患者', 'Select an authorized patient')} onChange={setSelectedPatient} />}
          <Box><Button variant="contained" disabled={saving || !selectedTemplate || !selectedPatient}
            onClick={() => void issueDocument()}>{text('发出知情同意', 'Send consent request')}</Button></Box>
          {!templates.length && <Typography color="text.secondary">{text('先创建一份模板。', 'Create a template first.')}</Typography>}
        </>}
      </Stack></Paper>}
    </Stack>
    {listVisible && <><Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap sx={{ mb: 2 }}>
      <TextField placeholder={patient ? text('搜索同意书或状态','Search forms or status') : text('搜索患者、同意书或状态', 'Search patients, consent forms, or status')} size="small" value={search} onChange={(event) => setSearch(event.target.value)}
        InputProps={{ startAdornment: <InputAdornment position="start"><SearchIcon /></InputAdornment> }} />
      <Button variant="outlined" disabled={loading} onClick={() => void load()}>{text('刷新', 'Refresh')}</Button>
    </Stack>
    {isCompact ? <Stack spacing={1.25}>
      {loading ? <Paper variant="outlined" sx={{ p: 2, textAlign: 'center' }}><CircularProgress size={22} /></Paper>
        : filtered.length === 0 ? <Paper variant="outlined" sx={{ p: 2, textAlign: 'center' }}>
          <Typography variant="body2" color="text.secondary">
            {search ? text('没有匹配的知情同意。', 'No consent forms match your search.') : text('暂无知情同意记录。', 'No consent records yet.')}
          </Typography>
        </Paper>
        : filtered.map((document) => <Paper key={document.id} variant="outlined" sx={{ p: 1.5 }}>
          <Stack direction="row" justifyContent="space-between" alignItems="flex-start" gap={1}>
            <Box sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
              <Typography variant="subtitle2" fontWeight={700}>{document.title}<ProjectLabel row={document}/></Typography>
              <Typography variant="body2" color="text.secondary">
                {document.patient_name || '患者'}{document.signed_name ? ` · ${document.signed_name}` : ''}
              </Typography>
            </Box>
            <Chip size="small" sx={{ flexShrink: 0 }} label={statusLabels[document.status] || '状态未知'}
              color={document.status === 'signed' ? 'success' : document.status === 'declined' ? 'error' : 'warning'} />
          </Stack>
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.5 }}>
            {document.signed_at ? new Date(document.signed_at).toLocaleString() : '—'}
          </Typography>
          <Stack direction="row" flexWrap="wrap" gap={1} mt={1}>
            <Button size="small" startIcon={<VisibilityIcon />} disabled={documentLoading} onClick={() => void openDocument(document)}>
              {text('查看同意书', 'View consent form')}
            </Button>
            <Button size="small" startIcon={<DownloadIcon />} onClick={() => void downloadDocument(document)}>
              {text('下载同意书', 'Download consent form')}
            </Button>
          </Stack>
        </Paper>)}
    </Stack> : <TableContainer component={Paper} variant="outlined"><Table>
      <TableHead><TableRow>
        <TableCell>{text('患者', 'Patient')}</TableCell><TableCell>{text('患者编号', 'Patient ID')}</TableCell><TableCell>{text('同意书', 'Consent form')}</TableCell>
        <TableCell>{text('签署/回应时间', 'Signed / response time')}</TableCell><TableCell>{text('状态', 'Status')}</TableCell><TableCell>{text('签署姓名', 'Signer')}</TableCell><TableCell align="right">{text('操作', 'Actions')}</TableCell>
      </TableRow></TableHead>
      <TableBody>
        {loading ? <TableRow><TableCell colSpan={7} align="center"><CircularProgress size={22} /></TableCell></TableRow>
          : filtered.length === 0 ? <TableRow><TableCell colSpan={7} align="center">
            {search ? text('没有匹配的知情同意。', 'No consent forms match your search.') : text('暂无知情同意记录。', 'No consent records yet.')}
          </TableCell></TableRow>
          : filtered.map((document) => <TableRow key={document.id}>
            <TableCell>{document.patient_name || '患者'}</TableCell>
            <TableCell>{document.patient_id}</TableCell><TableCell>{document.title}<ProjectLabel row={document}/></TableCell>
            <TableCell>{document.signed_at ? new Date(document.signed_at).toLocaleString() : '—'}</TableCell>
            <TableCell><Chip size="small" label={statusLabels[document.status] || '状态未知'}
              color={document.status === 'signed' ? 'success' : document.status === 'declined' ? 'error' : 'warning'} /></TableCell>
            <TableCell>{document.signed_name || '—'}</TableCell><TableCell align="right">
              <IconButton aria-label={text('查看同意书', 'View consent form')} disabled={documentLoading} onClick={() => void openDocument(document)}><VisibilityIcon /></IconButton>
              <IconButton aria-label={text('下载同意书', 'Download consent form')} onClick={() => void downloadDocument(document)}><DownloadIcon /></IconButton>
            </TableCell>
          </TableRow>)}
      </TableBody>
    </Table></TableContainer>}</>}
    <Dialog open={!!selectedDocument} onClose={() => setSelectedDocument(null)} fullScreen={isCompact} maxWidth="md" fullWidth>
      <DialogTitle>{selectedDocument?.title || '知情同意'}</DialogTitle>
      <DialogContent dividers>
        {documentLoading ? <CircularProgress /> : selectedDocument && <Stack spacing={2}>
          <Typography color="text.secondary">{text('患者：', 'Patient: ')}{selectedDocument.patient_name ||
            selectedDocument.patient_id}
            {' · '}{statusLabels[selectedDocument.status] || '状态未知'}</Typography>
          <ProjectLabel row={selectedDocument}/>
          <Typography sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{selectedDocument.body}</Typography>
          {selectedDocument.signed_name && <Typography>{text('签署姓名：', 'Signer: ')}{selectedDocument.signed_name}</Typography>}
        </Stack>}
      </DialogContent>
      <DialogActions><Button onClick={() => setSelectedDocument(null)}>{text('关闭', 'Close')}</Button></DialogActions>
    </Dialog>
  </Box>;
}
export default InformedConsent;
