import WorkspaceHeading from '../../components/common/WorkspaceHeading';
import { Link, useSearchParams } from 'react-router-dom';
import AccountStatusButton from "../../components/Admin/AccountStatusButton";
import React, { useState, useEffect, useMemo } from 'react';
import {
  Alert,
  Autocomplete,
  Box,
  Typography,
  Button,
  Paper,
  TextField,
  InputAdornment,
  Chip,
  type ChipProps,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  MenuItem,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TablePagination,
  CircularProgress,
  Card,
  CardContent,
  Stack,
} from '@mui/material';
import SearchIcon from '@mui/icons-material/Search';
import AddIcon from '@mui/icons-material/Add';
import LocalOfferOutlinedIcon from '@mui/icons-material/LocalOfferOutlined';
import apiClient from '../../services/api';
import AccountCreateDialog from '../../components/Admin/AccountCreateDialog';
import { useInterface } from '../../interface/InterfaceProvider';
import { apiErrorMessage } from '../../services/patientErrors';

interface TagOption {
  id: string;
  name: string;
  category: string;
  color?: string;
}

function tagChipColor(value?: string): ChipProps['color'] {
  switch (value) {
    case 'primary': case 'secondary': case 'info': case 'success': case 'warning': case 'error':
      return value;
    default:
      return 'default';
  }
}

// 患者账号与临床患者档案是不同的实体。此页面管理 users 中的患者账号。
interface PatientRow {
  id?: string;
  name?: string;
  age?: number;
  gender?: string;
  contact_number?: string;
  email?: string;
  address?: string;
  diagnosis?: string;
  doctor_assigned?: string;
  treatment_plan?: string;
  admission_date?: string;
  status?: string;
  tags?: string[];
}

const PatientManagement: React.FC = () => {
  const { text } = useInterface();
  const [searchParams, setSearchParams] = useSearchParams();
  const [isLoading, setIsLoading] = useState(true);
  const [patients, setPatients] = useState<PatientRow[]>([]);
  const [tagOptions, setTagOptions] = useState<TagOption[]>([]);
  const [selectedTag, setSelectedTag] = useState(() => searchParams.get('tag') || '');
  const [tagDialogPatient, setTagDialogPatient] = useState<PatientRow | null>(null);
  const [draftTags, setDraftTags] = useState<string[]>([]);
  const [savingTags, setSavingTags] = useState(false);
  const [tagSaveError, setTagSaveError] = useState('');
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(0);
  const [rowsPerPage, setRowsPerPage] = useState(25);
  const [error, setError] = useState<string | null>(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const [createOpen, setCreateOpen] = useState(false);

  const tagColorMap = useMemo(() => {
    const map = new Map<string, string>();
    tagOptions.forEach(opt => { if (opt.name) map.set(opt.name, opt.color || 'default'); });
    return map;
  }, [tagOptions]);

  const tagNames = useMemo(() => Array.from(new Set(tagOptions.map(opt => opt.name))), [tagOptions]);

  useEffect(() => {
    let cancelled = false;
    apiClient.get('/admin/tags')
      .then(res => { if (!cancelled && Array.isArray(res.data)) setTagOptions(res.data); })
      .catch(() => { /* 标签字典暂不可用时不阻断患者列表 */ });
    return () => { cancelled = true; };
  }, [reloadKey]);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      const fetchPatients = async () => {
        setIsLoading(true);
        setError(null);

        try {
          const response = await apiClient.get('/admin/patients', {
            params: {
              skip: page * rowsPerPage,
              limit: rowsPerPage,
              q: searchTerm.trim() || undefined,
              tag: selectedTag || undefined,
            },
            signal: controller.signal,
          });
          if (!Array.isArray(response.data)) throw new Error(text('患者列表格式无效', 'Invalid patient list response.'));
          if (!cancelled) {
            setPatients(response.data);
            setTotal(Number(response.headers['x-total-count']) || 0);
          }
        } catch (err: any) {
          if (!cancelled && err.name !== 'CanceledError' && err.name !== 'AbortError') {
            const errorMessage = err.response
              ? `${text('获取患者数据失败', 'Could not fetch patient data')}: ${err.response.status} ${err.response.statusText || ''}${err.response.data?.detail ? ` (${err.response.data.detail})` : ''}`
              : `${text('获取患者数据失败', 'Could not fetch patient data')}: ${err.message || text('未知错误', 'Unknown error')}`;
            setError(errorMessage);
          }
        } finally {
          if (!cancelled) setIsLoading(false);
        }
      };
      void fetchPatients();
    }, 250);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [reloadKey, text, page, rowsPerPage, searchTerm, selectedTag]);

  const handleTagFilterChange = (nextTag: string) => {
    setSelectedTag(nextTag);
    setPage(0);
    const params = new URLSearchParams(searchParams);
    if (nextTag) params.set('tag', nextTag);
    else params.delete('tag');
    setSearchParams(params, { replace: true });
  };

  const openTagDialog = (patient: PatientRow) => {
    setTagDialogPatient(patient);
    setDraftTags(patient.tags ? [...patient.tags] : []);
    setTagSaveError('');
  };

  const handleSaveTags = async () => {
    if (!tagDialogPatient?.id) return;
    setSavingTags(true);
    setTagSaveError('');
    try {
      await apiClient.put(`/admin/patients/${tagDialogPatient.id}/tags`, { tags: draftTags });
      setTagDialogPatient(null);
      setReloadKey(key => key + 1);
    } catch (err: any) {
      setTagSaveError(apiErrorMessage(err, text('保存患者标签失败，请重试。', 'Failed to save patient tags.')));
    } finally {
      setSavingTags(false);
    }
  };

  const handleSearchChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    setSearchTerm(event.target.value);
    setPage(0);
  };


  const statusLabel = (status?: string) => status === '正常' ? text('正常', 'Active') : status || '—';

  const renderText = (value: unknown) => {
    if (value === null || value === undefined || value === '') {
      return '—';
    }
    return String(value);
  };

  return (
    <Box>
      <WorkspaceHeading mb={1} title={text('患者管理', 'Patient management')}>
        <Button variant="contained" color="primary" startIcon={<AddIcon />} onClick={() => setCreateOpen(true)}>
          {text('添加患者', 'Add patient')}
        </Button>
      </WorkspaceHeading>

      <Stack direction="row" flexWrap="wrap" alignItems="center" gap={1} mb={2}>
        <Button component={Link} to="/app/admin/clinical">{text('打开患者档案目录', 'Open patient records')}</Button>
        <Button component={Link} to="/app/admin/tags" startIcon={<LocalOfferOutlinedIcon />}>
          {text('管理分层标签', 'Manage tags')}
        </Button>
      </Stack>
      <Paper sx={{ p: 2, mb: 3 }}>
        {error && <Alert severity="error" sx={{ mb: 2 }} action={
          <Button color="inherit" onClick={() => setReloadKey(key => key + 1)}>{text('重试', 'Retry')}</Button>
        }>{error}</Alert>}
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5} alignItems={{ xs: 'stretch', sm: 'center' }} mb={2}>
          <TextField
            placeholder={text('姓名、ID、诊断或医生', 'Name, ID, diagnosis or doctor')}
            inputProps={{ maxLength: 100, 'aria-label': text('搜索患者', 'Search patients') }}
            variant="outlined"
            size="small"
            value={searchTerm}
            onChange={handleSearchChange}
            InputProps={{
              startAdornment: (
                <InputAdornment position="start">
                  <SearchIcon />
                </InputAdornment>
              ),
            }}
            sx={{ width: { xs: '100%', sm: 300 }, maxWidth: '100%' }}
          />
          <TextField
            select
            size="small"
            label={text('按分层标签筛选', 'Filter by tag')}
            value={selectedTag}
            onChange={e => handleTagFilterChange(e.target.value)}
            sx={{ minWidth: { xs: '100%', sm: 180 } }}
          >
            <MenuItem value="">{text('全部标签', 'All tags')}</MenuItem>
            {selectedTag && !tagNames.includes(selectedTag) && (
              <MenuItem value={selectedTag}>{selectedTag}</MenuItem>
            )}
            {tagNames.map(name => (
              <MenuItem key={name} value={name}>{name}</MenuItem>
            ))}
          </TextField>
        </Stack>

        {patients.length === 0 ? (
          isLoading ? <Box role="status" sx={{ py: 3, textAlign: 'center' }}>
            <CircularProgress size={20} aria-label={text('患者数据加载中', 'Loading patients')} />
          </Box> : !error && <Box sx={{ p: 4, textAlign: 'center' }}>
            <Typography variant="body1" color="text.secondary">
              {searchTerm.trim() ? text('没有符合搜索条件的患者', 'No patients match your search') : text('暂无患者数据', 'No patient data yet')}
            </Typography>
            {searchTerm.trim() && <Button onClick={() => { setSearchTerm(''); setPage(0); }}>
              {text('清除搜索', 'Clear search')}
            </Button>}
          </Box>
        ) : (
          <>
          {isLoading && <CircularProgress size={20} aria-label={text('正在更新患者列表', 'Updating patient list')} />}
          <Stack spacing={1.5} sx={{ display: { xs: 'flex', md: 'none' } }}>
            {patients.map((patient, index) => (
              <Card key={patient.id || `patient-card-${index}`} variant="outlined">
                <CardContent sx={{ '&:last-child': { pb: 2 } }}>
                  <Box display="flex" justifyContent="space-between" alignItems="flex-start" gap={1}>
                    <Box minWidth={0}>
                      <Typography variant="subtitle1" fontWeight={600} sx={{ overflowWrap: 'anywhere' }}>{renderText(patient.name)}</Typography>
                      <Typography variant="caption" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>{renderText(patient.id)}</Typography>
                    </Box>
                    <Chip label={statusLabel(patient.status)} size="small" sx={{ flexShrink: 0 }} />
                  </Box>
                  <Box mt={1} display="grid" gridTemplateColumns="auto minmax(0,1fr)" columnGap={1} rowGap={0.75}>
                    <Typography variant="body2" color="text.secondary">{text('年龄/性别', 'Age / gender')}</Typography><Typography variant="body2">{patient.age != null ? `${patient.age}${text('岁', ' y/o')}` : '—'} / {renderText(patient.gender)}</Typography>
                    <Typography variant="body2" color="text.secondary">{text('诊断', 'Diagnosis')}</Typography><Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{renderText(patient.diagnosis)}</Typography>
                    <Typography variant="body2" color="text.secondary">{text('主治医生', 'Doctor')}</Typography><Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{renderText(patient.doctor_assigned)}</Typography>
                    <Typography variant="body2" color="text.secondary">{text('治疗方案', 'Treatment plan')}</Typography><Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{renderText(patient.treatment_plan)}</Typography>
                    <Typography variant="body2" color="text.secondary">{text('联系方式', 'Contact')}</Typography><Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{renderText(patient.contact_number)}</Typography>
                    <Typography variant="body2" color="text.secondary">{text('标签', 'Tags')}</Typography>
                    <Stack direction="row" spacing={0.5} flexWrap="wrap" useFlexGap alignItems="center">
                      {(patient.tags || []).length > 0
                        ? (patient.tags || []).map(tag => (
                          <Chip key={tag} size="small" label={tag} color={tagChipColor(tagColorMap.get(tag))} />
                        ))
                        : <Typography variant="body2" color="text.secondary">—</Typography>}
                    </Stack>
                  </Box>
                  <Stack direction="row" spacing={1} mt={1.5} alignItems="center" flexWrap="wrap" useFlexGap>
                    <Button size="small" variant="outlined" startIcon={<LocalOfferOutlinedIcon />} onClick={() => openTagDialog(patient)}>
                      {text('编辑标签', 'Tags')}
                    </Button>
                    <AccountStatusButton account={patient} role="patient" onUpdated={() => setReloadKey(key => key + 1)} />
                  </Stack>
                </CardContent>
              </Card>
            ))}
          </Stack>
          <TableContainer sx={{ display: { xs: 'none', md: 'block' }, '& th': { whiteSpace: 'nowrap' } }}>
            <Table sx={{ minWidth: 980 }}>
              <TableHead>
                <TableRow>
                  <TableCell>{text('患者ID', 'Patient ID')}</TableCell>
                  <TableCell>{text('姓名', 'Name')}</TableCell>
                  <TableCell>{text('年龄/性别', 'Age / gender')}</TableCell>
                  <TableCell>{text('诊断', 'Diagnosis')}</TableCell>
                  <TableCell>{text('主治医生', 'Doctor')}</TableCell>
                  <TableCell>{text('分层标签', 'Tags')}</TableCell>
                  <TableCell>{text('联系方式', 'Contact')}</TableCell>
                  <TableCell>{text('状态', 'Status')}</TableCell>
                  <TableCell>{text('操作', 'Actions')}</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {patients.map((patient, index) => (
                  <TableRow key={patient.id || `patient-${index}`}>
                    <TableCell>{renderText(patient.id)}</TableCell>
                    <TableCell>{renderText(patient.name)}</TableCell>
                    <TableCell>
                      {patient.age != null ? `${patient.age}${text('岁', ' y/o')}` : '—'}/{renderText(patient.gender)}
                    </TableCell>
                    <TableCell>{renderText(patient.diagnosis)}</TableCell>
                    <TableCell>{renderText(patient.doctor_assigned)}</TableCell>
                    <TableCell>
                      <Stack direction="row" spacing={0.5} flexWrap="wrap" useFlexGap alignItems="center">
                        {(patient.tags || []).length > 0
                          ? (patient.tags || []).map(tag => (
                            <Chip key={tag} size="small" label={tag} color={tagChipColor(tagColorMap.get(tag))} />
                          ))
                          : <Typography variant="caption" color="text.secondary">—</Typography>}
                      </Stack>
                    </TableCell>
                    <TableCell>{renderText(patient.contact_number)}</TableCell>
                    <TableCell>
                      {patient.status ? (
                        <Chip label={statusLabel(patient.status)} size="small" />
                      ) : (
                        '—'
                      )}
                    </TableCell>
                    <TableCell>
                      <Stack direction="row" spacing={0.5} alignItems="center">
                        <Button size="small" variant="text" startIcon={<LocalOfferOutlinedIcon />} onClick={() => openTagDialog(patient)}>
                          {text('标签', 'Tags')}
                        </Button>
                        <AccountStatusButton account={patient} role="patient" onUpdated={() => setReloadKey(key => key + 1)} />
                      </Stack>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableContainer>
          <TablePagination
            component="div"
            count={total}
            page={page}
            onPageChange={(_, nextPage) => setPage(nextPage)}
            rowsPerPage={rowsPerPage}
            onRowsPerPageChange={(event) => { setRowsPerPage(Number(event.target.value)); setPage(0); }}
            rowsPerPageOptions={[10, 25, 50, 100]}
            labelRowsPerPage={text('每页行数', 'Rows per page')}
            labelDisplayedRows={({ from, to, count }) => `${from}–${to} / ${count}`}
          />
          </>
        )}
      </Paper>
      <AccountCreateDialog open={createOpen} title={text('添加患者', 'Add patient')} path="/admin/patients" role="patient" onClose={() => setCreateOpen(false)} onCreated={() => setReloadKey(key => key + 1)} />
      <Dialog open={Boolean(tagDialogPatient)} onClose={() => !savingTags && setTagDialogPatient(null)} maxWidth="xs" fullWidth>
        <DialogTitle>{text('编辑患者分层标签', 'Edit patient tags')}</DialogTitle>
        <DialogContent dividers>
          <Stack spacing={2} sx={{ pt: 0.5 }}>
            {tagSaveError && <Alert severity="error">{tagSaveError}</Alert>}
            <Typography variant="body2" color="text.secondary">
              {text('患者：', 'Patient: ')}<strong>{tagDialogPatient?.name || tagDialogPatient?.id}</strong>
            </Typography>
            <Autocomplete
              multiple
              options={tagNames}
              value={draftTags}
              onChange={(_, value) => setDraftTags(value)}
              renderTags={(value, getTagProps) =>
                value.map((option, index) => (
                  <Chip
                    {...getTagProps({ index })}
                    key={option}
                    size="small"
                    label={option}
                    color={tagChipColor(tagColorMap.get(option))}
                  />
                ))
              }
              renderInput={(params) => (
                <TextField
                  {...params}
                  label={text('选择分层标签', 'Select tags')}
                  placeholder={tagNames.length > 0 ? text('可多选', 'Select one or more') : text('请先前往标签管理创建', 'Create tags first')}
                />
              )}
            />
            {tagNames.length === 0 && (
              <Typography variant="caption" color="text.secondary">
                {text('暂无可选标签，可先前往', 'No tags yet. ')}
                <Link to="/app/admin/tags">{text('标签管理', 'Tag management')}</Link>
                {text('创建。', ' to create some.')}
              </Typography>
            )}
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setTagDialogPatient(null)} disabled={savingTags}>{text('取消', 'Cancel')}</Button>
          <Button variant="contained" onClick={() => void handleSaveTags()} disabled={savingTags}>
            {savingTags ? text('保存中…', 'Saving…') : text('保存', 'Save')}
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
};

export default PatientManagement;
