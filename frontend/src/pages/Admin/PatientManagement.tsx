import React, { useState, useEffect, useMemo } from 'react';
import {
  Box,
  Typography,
  Button,
  Paper,
  TextField,
  InputAdornment,
  Chip,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  CircularProgress,
  Card,
  CardContent,
  Stack,
} from '@mui/material';
import SearchIcon from '@mui/icons-material/Search';
import AddIcon from '@mui/icons-material/Add';
import apiClient from '../../services/api';
import { apiErrorMessage } from '../../services/patientErrors';
import AccountCreateDialog from '../../components/Admin/AccountCreateDialog';
import { useInterface } from '../../interface/InterfaceProvider';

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
}

const PatientManagement: React.FC = () => {
  const { text } = useInterface();
  const [isLoading, setIsLoading] = useState(true);
  const [patients, setPatients] = useState<PatientRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const [createOpen, setCreateOpen] = useState(false);
  const [actionError, setActionError] = useState('');

  useEffect(() => {
    let cancelled = false;

    const fetchPatients = async () => {
      setIsLoading(true);
      setError(null);

      try {
        const rows: PatientRow[] = [];
        const limit = 1000;
        for (let skip = 0; ; skip += limit) {
          const response = await apiClient.get('/admin/patients', { params: { skip, limit } });
          if (!Array.isArray(response.data)) throw new Error(text('患者列表格式无效', 'Invalid patient list response.'));
          rows.push(...response.data);
          if (response.data.length < limit) break;
        }
        if (!cancelled) {
          setPatients(rows);
        }
      } catch (err: any) {
        if (!cancelled) {
          const errorMessage = err.response
            ? `${text('获取患者数据失败', 'Could not fetch patient data')}: ${err.response.status} ${err.response.statusText || ''}${err.response.data?.detail ? ` (${err.response.data.detail})` : ''}`
            : `${text('获取患者数据失败', 'Could not fetch patient data')}: ${err.message || text('未知错误', 'Unknown error')}`;
          setError(errorMessage);
        }
      } finally {
        if (!cancelled) {
          setIsLoading(false);
        }
      }
    };

    fetchPatients();
    return () => {
      cancelled = true;
    };
  }, [reloadKey, text]);

  // 客户端关键词搜索
  const filteredPatients = useMemo(() => {
    const keyword = searchTerm.trim().toLowerCase();
    if (!keyword) {
      return patients;
    }
    return patients.filter(patient =>
      [patient.name, patient.id, patient.diagnosis, patient.doctor_assigned]
        .filter(Boolean)
        .some(field => String(field).toLowerCase().includes(keyword))
    );
  }, [patients, searchTerm]);

  const handleSearchChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    setSearchTerm(event.target.value);
  };

  const handleAccountStatus = async (patient: PatientRow) => {
    setActionError('');
    try {
      await apiClient.put(`/admin/accounts/${patient.id}/active`, { active: patient.status !== '正常' });
      setReloadKey(key => key + 1);
    } catch (failure: any) {
      setActionError(apiErrorMessage(failure, text('账号状态更新失败，请重试。', 'Could not update account status. Please retry.')));
    }
  };

  const statusLabel = (status?: string) => status === '正常' ? text('正常', 'Active') : status || '—';

  const renderText = (value: unknown) => {
    if (value === null || value === undefined || value === '') {
      return '—';
    }
    return String(value);
  };

  // 加载中
  if (isLoading && patients.length === 0) {
    return (
      <Box display="flex" justifyContent="center" alignItems="center" height="300px">
        <CircularProgress />
        <Typography variant="body1" sx={{ ml: 2 }}>
          {text('患者数据加载中...', 'Loading patient data…')}
        </Typography>
      </Box>
    );
  }

  // 加载失败：真实错误状态 + 重试
  if (error && patients.length === 0) {
    return (
      <Box display="flex" flexDirection="column" justifyContent="center" alignItems="center" height="300px">
        <Typography color="error" variant="body1" gutterBottom>
          {error}
        </Typography>
        <Button variant="outlined" onClick={() => setReloadKey(key => key + 1)}>
          {text('重试', 'Retry')}
        </Button>
      </Box>
    );
  }

  return (
    <Box>
      <Box display="flex" justifyContent="space-between" alignItems="center" mb={3}>
        <Typography variant="h5" component="h1">
          {text('患者管理', 'Patient management')}
        </Typography>
        <Box textAlign="right">
          <Button variant="contained" color="primary" startIcon={<AddIcon />} onClick={() => setCreateOpen(true)}>
            {text('添加患者', 'Add patient')}
          </Button>
        </Box>
      </Box>

      <Paper sx={{ p: 2, mb: 3 }}>
        {error && <Typography color="error" role="alert" sx={{ mb: 2 }}>{error}</Typography>}
        {actionError && <Typography color="error" role="alert" sx={{ mb: 2 }}>{actionError}</Typography>}
        {isLoading && <CircularProgress size={20} sx={{ mb: 1 }} />}
        <Box display="flex" justifyContent="space-between" alignItems="center" mb={2}>
          <TextField
            placeholder={text('搜索患者姓名、ID、诊断或医生...', 'Search by name, ID, diagnosis, or doctor…')}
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
        </Box>

        {filteredPatients.length === 0 ? (
          <Box sx={{ p: 4, textAlign: 'center' }}>
            <Typography variant="body1" color="text.secondary">
              {text('暂无患者数据', 'No patient data yet')}
            </Typography>
            <Typography variant="caption" color="text.disabled" display="block" sx={{ mt: 1 }}>
              {searchTerm ? text('没有符合搜索条件的患者', 'No patients match your search') : text('患者账号会显示在这里', 'Patient accounts will appear here')}
            </Typography>
          </Box>
        ) : (
          <>
          <Stack spacing={1.5} sx={{ display: { xs: 'flex', md: 'none' } }}>
            {filteredPatients.map((patient, index) => (
              <Card key={patient.id || `patient-card-${index}`} variant="outlined">
                <CardContent sx={{ '&:last-child': { pb: 2 } }}>
                  <Box display="flex" justifyContent="space-between" alignItems="flex-start" gap={1}>
                    <Box minWidth={0}>
                      <Typography variant="subtitle1" fontWeight={600} sx={{ overflowWrap: 'anywhere' }}>{renderText(patient.name)}</Typography>
                      <Typography variant="caption" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>{renderText(patient.id)}</Typography>
                    </Box>
                    <Chip label={statusLabel(patient.status)} size="small" />
                  </Box>
                  <Box mt={1} display="grid" gridTemplateColumns="auto minmax(0,1fr)" columnGap={1} rowGap={0.75}>
                    <Typography variant="body2" color="text.secondary">{text('年龄/性别', 'Age / gender')}</Typography><Typography variant="body2">{patient.age != null ? `${patient.age}${text('岁', ' y/o')}` : '—'} / {renderText(patient.gender)}</Typography>
                    <Typography variant="body2" color="text.secondary">{text('诊断', 'Diagnosis')}</Typography><Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{renderText(patient.diagnosis)}</Typography>
                    <Typography variant="body2" color="text.secondary">{text('主治医生', 'Doctor')}</Typography><Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{renderText(patient.doctor_assigned)}</Typography>
                    <Typography variant="body2" color="text.secondary">{text('治疗方案', 'Treatment plan')}</Typography><Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{renderText(patient.treatment_plan)}</Typography>
                    <Typography variant="body2" color="text.secondary">{text('联系方式', 'Contact')}</Typography><Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{renderText(patient.contact_number)}</Typography>
                  </Box>
                  <Button size="small" sx={{ mt: 1 }} onClick={() => void handleAccountStatus(patient)}>{patient.status === '正常' ? text('停用账号', 'Deactivate account') : text('恢复账号', 'Restore account')}</Button>
                </CardContent>
              </Card>
            ))}
          </Stack>
          <TableContainer sx={{ display: { xs: 'none', md: 'block' } }}>
            <Table>
              <TableHead>
                <TableRow>
                  <TableCell>{text('患者ID', 'Patient ID')}</TableCell>
                  <TableCell>{text('姓名', 'Name')}</TableCell>
                  <TableCell>{text('年龄/性别', 'Age / gender')}</TableCell>
                  <TableCell>{text('诊断', 'Diagnosis')}</TableCell>
                  <TableCell>{text('主治医生', 'Doctor')}</TableCell>
                  <TableCell>{text('治疗方案', 'Treatment plan')}</TableCell>
                  <TableCell>{text('联系方式', 'Contact')}</TableCell>
                  <TableCell>{text('状态', 'Status')}</TableCell>
                  <TableCell>{text('账号', 'Account')}</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {filteredPatients.map((patient, index) => (
                  <TableRow key={patient.id || `patient-${index}`}>
                    <TableCell>{renderText(patient.id)}</TableCell>
                    <TableCell>{renderText(patient.name)}</TableCell>
                    <TableCell>
                      {patient.age != null ? `${patient.age}${text('岁', ' y/o')}` : '—'}/{renderText(patient.gender)}
                    </TableCell>
                    <TableCell>{renderText(patient.diagnosis)}</TableCell>
                    <TableCell>{renderText(patient.doctor_assigned)}</TableCell>
                    <TableCell>{renderText(patient.treatment_plan)}</TableCell>
                    <TableCell>{renderText(patient.contact_number)}</TableCell>
                    <TableCell>
                      {patient.status ? (
                        <Chip label={statusLabel(patient.status)} size="small" />
                      ) : (
                        '—'
                      )}
                    </TableCell>
                    <TableCell>
                      <Button size="small" onClick={() => void handleAccountStatus(patient)}>{patient.status === '正常' ? text('停用', 'Deactivate') : text('恢复', 'Restore')}</Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableContainer>
          </>
        )}
      </Paper>
      <AccountCreateDialog open={createOpen} title={text('添加患者', 'Add patient')} path="/admin/patients" role="patient" onClose={() => setCreateOpen(false)} onCreated={() => setReloadKey(key => key + 1)} />
    </Box>
  );
};

export default PatientManagement;
