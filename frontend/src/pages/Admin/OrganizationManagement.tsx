import { useInterface } from '../../interface/InterfaceProvider';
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
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Alert,
  FormControl,
  InputLabel,
  Select,
  MenuItem,
} from '@mui/material';
import SearchIcon from '@mui/icons-material/Search';
import AddIcon from '@mui/icons-material/Add';
import apiClient from '../../services/api';
import { apiErrorMessage } from '../../services/patientErrors';

// 组织机构管理：数据和状态变更来自 /api/admin/organizations。
interface OrganizationRow {
  id?: string;
  name?: string;
  type?: string;
  address?: string;
  contact_person?: string;
  contact_phone?: string;
  status?: string;
}

const OrganizationManagement: React.FC = () => {
  const { label: uiLabel } = useInterface();
  const [isLoading, setIsLoading] = useState(true);
  const [organizations, setOrganizations] = useState<OrganizationRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const [createOpen, setCreateOpen] = useState(false);
  const [orgName, setOrgName] = useState('');
  const [orgType, setOrgType] = useState('hospital');
  const [orgAddress, setOrgAddress] = useState('');
  const [contactPerson, setContactPerson] = useState('');
  const [contactPhone, setContactPhone] = useState('');
  const [actionError, setActionError] = useState('');

  useEffect(() => {
    let cancelled = false;

    const fetchOrganizations = async () => {
      setIsLoading(true);
      setError(null);

      try {
        const response = await apiClient.get('/admin/organizations');
        if (!cancelled) {
          setOrganizations(Array.isArray(response.data) ? response.data : []);
        }
      } catch (err: any) {
        if (!cancelled) {
          const errorMessage = err.response
            ? `获取组织机构数据失败: ${err.response.status} ${err.response.statusText || ''}${err.response.data?.detail ? ` (${err.response.data.detail})` : ''}`
            : `获取组织机构数据失败: ${err.message || '未知错误'}`;
          setError(errorMessage);
        }
      } finally {
        if (!cancelled) {
          setIsLoading(false);
        }
      }
    };

    fetchOrganizations();
    return () => {
      cancelled = true;
    };
  }, [reloadKey]);

  // 客户端关键词搜索
  const filteredOrganizations = useMemo(() => {
    const keyword = searchTerm.trim().toLowerCase();
    if (!keyword) {
      return organizations;
    }
    return organizations.filter(org =>
      [org.name, org.type, org.address, org.contact_person]
        .filter(Boolean)
        .some(field => String(field).toLowerCase().includes(keyword))
    );
  }, [organizations, searchTerm]);

  const handleSearchChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    setSearchTerm(event.target.value);
  };

  const renderText = (value: unknown) => {
    if (value === null || value === undefined || value === '') {
      return '—';
    }
    return String(value);
  };

  // 加载中
  if (isLoading && organizations.length === 0) {
    return (
      <Box display="flex" justifyContent="center" alignItems="center" height="300px">
        <CircularProgress />
        <Typography variant="body1" sx={{ ml: 2 }}>
          {uiLabel("组织机构数据加载中...")}
        </Typography>
      </Box>
    );
  }

  // 加载失败：真实错误状态 + 重试
  if (error && organizations.length === 0) {
    return (
      <Box display="flex" flexDirection="column" justifyContent="center" alignItems="center" height="300px">
        <Typography color="error" variant="body1" gutterBottom>
          {error}
        </Typography>
        <Button variant="outlined" onClick={() => setReloadKey(key => key + 1)}>
          {uiLabel("重试")}{' '}</Button>
      </Box>
    );
  }

  return (
    <Box>
      <Box display="flex" justifyContent="space-between" alignItems="center" mb={3}>
        <Typography variant="h5" component="h2">
          {uiLabel("组织机构管理")}
        </Typography>
        <Box textAlign="right">
          <Button variant="contained" color="primary" startIcon={<AddIcon />} onClick={() => setCreateOpen(true)}>
            {uiLabel("添加机构")}{' '}</Button>
        </Box>
      </Box>

      <Box mb={3}>
        {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
        {actionError && <Alert severity="error" sx={{ mb: 2 }}>{actionError}</Alert>}
        {isLoading && <CircularProgress size={20} sx={{ mb: 1 }} />}
        <TextField
          fullWidth
          placeholder={uiLabel("搜索机构名称或类型...")}
          variant="outlined"
          value={searchTerm}
          onChange={handleSearchChange}
          InputProps={{
            startAdornment: (
              <InputAdornment position="start">
                <SearchIcon />
              </InputAdornment>
            ),
          }}
        />
      </Box>

      <TableContainer component={Paper}>
        <Table>
          <TableHead>
            <TableRow>
              <TableCell>{uiLabel("机构名称")}</TableCell>
              <TableCell>{uiLabel("类型")}</TableCell>
              <TableCell>{uiLabel("地址")}</TableCell>
              <TableCell>{uiLabel("联系人")}</TableCell>
              <TableCell>{uiLabel("联系电话")}</TableCell>
              <TableCell>{uiLabel("状态")}</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {filteredOrganizations.length === 0 ? (
              <TableRow>
                <TableCell colSpan={6}>
                  <Box sx={{ p: 4, textAlign: 'center' }}>
                    <Typography variant="body1" color="text.secondary">
                      {uiLabel("暂无组织机构数据")}
                    </Typography>
                    <Typography variant="caption" color="text.disabled" display="block" sx={{ mt: 1 }}>
                      {searchTerm ? '没有符合搜索条件的机构' : '添加机构后会显示在这里'}
                    </Typography>
                  </Box>
                </TableCell>
              </TableRow>
            ) : (
              filteredOrganizations.map((org, index) => (
                <TableRow key={org.id || `org-${index}`}>
                  <TableCell>{renderText(org.name)}</TableCell>
                  <TableCell>{renderText(org.type)}</TableCell>
                  <TableCell>{renderText(org.address)}</TableCell>
                  <TableCell>{renderText(org.contact_person)}</TableCell>
                  <TableCell>{renderText(org.contact_phone)}</TableCell>
                  <TableCell>
                    {org.status ? (
                      <Chip
                        label={org.status === 'active' ? '正常' : uiLabel("停用")}
                        color={org.status === 'active' ? 'success' : 'default'}
                        size="small"
                      />
                    ) : (
                      '—'
                    )}
                    <Button size="small" onClick={async () => {
                      setActionError('');
                      try {
                        await apiClient.put(`/admin/organizations/${org.id}/active`, { active: org.status !== 'active' });
                        setReloadKey(key => key + 1);
                      } catch (failure: any) {
                        setActionError(apiErrorMessage(failure, '机构状态更新失败，请重试。'));
                      }
                    }}>{org.status === 'active' ? uiLabel("停用") : '恢复'}</Button>
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </TableContainer>
      <Dialog open={createOpen} onClose={() => setCreateOpen(false)}>
        <DialogTitle>{uiLabel("添加机构")}</DialogTitle>
        <DialogContent>
          {actionError && <Alert severity="error" sx={{ mb: 1 }}>{actionError}</Alert>}
          <TextField autoFocus required fullWidth margin="dense" label={uiLabel("机构名称")} value={orgName} onChange={event => setOrgName(event.target.value)} />
          <FormControl fullWidth margin="dense">
            <InputLabel id="organization-type-label">{uiLabel("机构类型")}</InputLabel>
            <Select labelId="organization-type-label" label={uiLabel("机构类型")} value={orgType} onChange={event => setOrgType(event.target.value)}>
              <MenuItem value="hospital">{uiLabel("医院")}</MenuItem><MenuItem value="clinic">{uiLabel("诊所")}</MenuItem><MenuItem value="research">{uiLabel("研究机构")}</MenuItem><MenuItem value="other">{uiLabel("其他")}</MenuItem>
            </Select>
          </FormControl>
          <TextField fullWidth margin="dense" label={uiLabel("地址")} value={orgAddress} onChange={event => setOrgAddress(event.target.value)} />
          <TextField fullWidth margin="dense" label={uiLabel("联系人")} value={contactPerson} onChange={event => setContactPerson(event.target.value)} />
          <TextField fullWidth margin="dense" label={uiLabel("联系电话")} value={contactPhone} onChange={event => setContactPhone(event.target.value)} />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setCreateOpen(false)}>{uiLabel("取消")}</Button>
          <Button variant="contained" disabled={!orgName.trim()} onClick={async () => {
            setActionError('');
            try {
              await apiClient.post('/admin/organizations', {
                name: orgName.trim(), type: orgType,
                address: orgAddress.trim() ? { detail: orgAddress.trim() } : {},
                contact_info: { person: contactPerson.trim(), phone: contactPhone.trim() },
              });
              setOrgName(''); setOrgAddress(''); setContactPerson(''); setContactPhone(''); setOrgType('hospital');
              setCreateOpen(false); setReloadKey(key => key + 1);
            } catch (failure: any) {
              setActionError(apiErrorMessage(failure, '机构保存失败，请检查信息后重试。'));
            }
          }}>{uiLabel("保存")}</Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
};

export default OrganizationManagement;
