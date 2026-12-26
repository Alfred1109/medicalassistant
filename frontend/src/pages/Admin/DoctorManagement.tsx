import { useAdminDirectory } from '../../components/Admin/useAdminDirectory';
import { recordTable } from '../../components/common/recordTable';
import DirectoryGroups from '../../components/Admin/DirectoryGroups';
import { useMediaQuery, useTheme } from '@mui/material';
import { formDialogSx } from '../../hooks/useFormExit';
import AccountStatusButton from "../../components/Admin/AccountStatusButton";
import { useInterface } from '../../interface/InterfaceProvider';
import React, { useState, useMemo } from 'react';
import {
  Box,
  Typography,
  Button,
  Paper,
  IconButton,
  Chip,
  TextField,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Grid,
  FormControl,
  InputLabel,
  Select,
  MenuItem,
  Avatar,
  ListItemAvatar,
  ListItemText,
  List,
  ListItem,
  Divider,
  Tabs,
  Tab,
  Stack,
  CircularProgress,
  SelectChangeEvent,
} from '@mui/material';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableContainer from '@mui/material/TableContainer';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import InputAdornment from '@mui/material/InputAdornment';
import SearchIcon from '@mui/icons-material/Search';
import AddIcon from '@mui/icons-material/Add';
import MoreVertIcon from '@mui/icons-material/MoreVert';
import PhoneIcon from '@mui/icons-material/Phone';
import WorkIcon from '@mui/icons-material/Work';
import EventIcon from '@mui/icons-material/Event';
import ArrowForwardIosIcon from '@mui/icons-material/ArrowForwardIos';
import PeopleIcon from '@mui/icons-material/People';
import { apiService } from '../../services/api';
import AccountCreateDialog from '../../components/Admin/AccountCreateDialog';
import { Doctor } from '../../types/doctor.types';

// 医生管理：列表数据来自真实接口 GET /api/admin/doctors（后端已实现查询）
const loadDirectory = (signal: AbortSignal) => apiService.admin.getDoctors(undefined, signal);

const DoctorManagement: React.FC = () => {
  const { label: uiLabel, text } = useInterface();
  const { rows: doctors, isLoading, error, reload } = useAdminDirectory(loadDirectory, '获取医生数据失败');
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedDoctor, setSelectedDoctor] = useState<Doctor | null>(null);
  const [filterDepartment, setFilterDepartment] = useState<string | null>(null);
  const [filterTitle, setFilterTitle] = useState('全部');
  const [detailDialogOpen, setDetailDialogOpen] = useState(false);
  const narrow = useMediaQuery(useTheme().breakpoints.down('md'));
  const [selectedView, setSelectedView] = useState<number | null>(null);
  const tabValue = selectedView ?? (narrow ? 1 : 0);
  const [createOpen, setCreateOpen] = useState(false);

  const titleOptions = useMemo(() => {
    const ts = Array.from(new Set(doctors.map(d => d.title).filter(Boolean)));
    return ['全部', ...ts];
  }, [doctors]);

  // 客户端筛选：科室 + 职称 + 关键词搜索
  const filteredDoctors = useMemo(() => {
    const keyword = searchTerm.trim().toLowerCase();
    return doctors.filter(doctor => {
      if (filterDepartment !== null && (doctor.department || '') !== filterDepartment) {
        return false;
      }
      if (filterTitle !== '全部' && doctor.title !== filterTitle) {
        return false;
      }
      if (keyword) {
        const haystack = [doctor.name, doctor.department, doctor.specialty, doctor.email, doctor.phone]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(keyword)) {
          return false;
        }
      }
      return true;
    });
  }, [doctors, filterDepartment, filterTitle, searchTerm]);

  const handleViewDoctor = (doctor: Doctor) => {
    setSelectedDoctor(doctor);
    setDetailDialogOpen(true);
  };

  const handleCloseDialog = () => {
    setDetailDialogOpen(false);
    setSelectedDoctor(null);
  };


  const handleFilterTitleChange = (event: SelectChangeEvent<string>) => {
    setFilterTitle(event.target.value);
  };

  const loginLabel = (doctor: Doctor) => uiLabel(doctor.is_active === false ? "账号已停用" : doctor.is_active === true ? "账号正常" : "账号状态待核实");

  const getStatusColor = (status: string) => {
    switch (status) {
      case '在职':
        return 'success';
      case '休假':
        return 'warning';
      case '离职':
        return 'error';
      default:
        return 'default';
    }
  };

  // 加载中
  if (isLoading) {
    return (
      <Box display="flex" justifyContent="center" alignItems="center" height="300px">
        <CircularProgress />
        <Typography variant="body1" sx={{ ml: 2 }}>
          {uiLabel("医生数据加载中...")}
        </Typography>
      </Box>
    );
  }

  // 加载失败：真实错误状态 + 重试
  if (error) {
    return (
      <Box display="flex" flexDirection="column" justifyContent="center" alignItems="center" height="300px">
        <Typography color="error" variant="body1" gutterBottom>
          {error}
        </Typography>
        <Button variant="outlined" onClick={reload}>
          {uiLabel("重试")}{' '}</Button>
      </Box>
    );
  }

  return (
    <Box>
      <Box display="flex" justifyContent="space-between" alignItems="center" flexWrap="wrap" gap={1} mb={3}>
        <Typography variant="h5" component="h1">
          {uiLabel("医生管理")}{' '}</Typography>
        <Box textAlign="right">
          <Button variant="contained" color="primary" startIcon={<AddIcon />} onClick={() => setCreateOpen(true)}>
            {uiLabel("添加医生")}{' '}</Button>
        </Box>
      </Box>

      {!error && !isLoading && <DirectoryGroups title={uiLabel("科室")} values={doctors.map(person => person.department)}
        selected={filterDepartment} onSelect={setFilterDepartment} />}
      <Box sx={{ mb: 2, display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr)', sm: 'minmax(0, 1fr) minmax(120px, 160px)' }, alignItems: 'center', gap: 1 }}>
        <TextField
          size="small" inputProps={{ 'aria-label': text('查找医生', 'Find doctor') }}
          fullWidth
          placeholder={text("姓名、科室或专长", "Name, department or specialty")}
          variant="outlined"
          value={searchTerm}
          onChange={event => setSearchTerm(event.target.value)}
          InputProps={{
            startAdornment: (
              <InputAdornment position="start">
                <SearchIcon />
              </InputAdornment>
            ),
          }}
        />



        <FormControl fullWidth>
          <InputLabel>{uiLabel("职称")}</InputLabel>
          <Select
            value={filterTitle}
            label={uiLabel("职称")}
            onChange={handleFilterTitleChange}
            size="small"
          >
            {titleOptions.map((title) => (
              <MenuItem key={title} value={title}>{title}</MenuItem>
            ))}
          </Select>
        </FormControl>
      </Box>

      <Box sx={{ borderBottom: 1, borderColor: 'divider', mb: 2 }}>
        <Tabs value={tabValue} onChange={(_, next) => setSelectedView(next)}>
          <Tab label={uiLabel("列表视图")} />
          <Tab label={uiLabel("卡片视图")} />
        </Tabs>
      </Box>

      {filteredDoctors.length === 0 ? (
        <Paper sx={{ p: 4, textAlign: 'center' }}>
          <Typography variant="body1" color="text.secondary">
            {uiLabel("暂无医生数据")}
          </Typography>
        </Paper>
      ) : tabValue === 0 ? (
        <TableContainer component={Paper} sx={{ '& th': { whiteSpace: 'nowrap' } }}>
          <Table sx={recordTable}>
            <TableHead>
              <TableRow>
                <TableCell>{uiLabel("医生姓名")}</TableCell>
                <TableCell>{uiLabel("科室")}</TableCell>
                <TableCell>{uiLabel("职称")}</TableCell>
                <TableCell>{uiLabel("专长")}</TableCell>
                <TableCell>{uiLabel("联系方式")}</TableCell>
                <TableCell>{uiLabel("患者数")}</TableCell>
                <TableCell>{uiLabel("状态")}</TableCell>
                <TableCell align="center">{uiLabel("操作")}</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {filteredDoctors.map((doctor: Doctor) => (
                <TableRow key={doctor.id}>
                  <TableCell data-field={uiLabel("医生姓名")}>
                    <Box display="flex" alignItems="center">
                      <Avatar sx={{ mr: 1, bgcolor: 'primary.main' }}>
                        {doctor.name?.charAt(0) || '?'}
                      </Avatar>
                      {doctor.name}
                    </Box>
                  </TableCell>
                  <TableCell data-field={uiLabel("科室")}>{doctor.department || '—'}</TableCell>
                  <TableCell data-field={uiLabel("职称")}>{doctor.title || '—'}</TableCell>
                  <TableCell data-field={uiLabel("专长")}>{doctor.specialty || '—'}</TableCell>
                  <TableCell data-field={uiLabel("联系方式")}>
                    <Box sx={{ minWidth: 0 }}>
                    <Typography variant="body2" color="text.secondary">
                      {doctor.phone || '—'}
                    </Typography>
                    <Typography variant="body2" color="text.secondary">
                      {doctor.email || '—'}
                    </Typography>
                    </Box>
                  </TableCell>
                  <TableCell data-field={uiLabel("患者数")}>{doctor.patients ?? uiLabel("暂无")}</TableCell>
                  <TableCell data-field={uiLabel("状态")}>
                    <Box sx={{ minWidth: 0 }}>
                    <Chip
                      label={doctor.status || uiLabel("未知")}
                      color={getStatusColor(doctor.status)}
                      size="small"
                    />
                    <Typography variant="caption" component="div">{loginLabel(doctor)}</Typography>
                    </Box>
                  </TableCell>
                  <TableCell data-field={uiLabel("操作")} align="center">
                    <IconButton
                      color="primary"
                    aria-label={uiLabel("查看医生详情") + " · " + doctor.name}
                      onClick={() => handleViewDoctor(doctor)}
                    >
                      <MoreVertIcon />
                    </IconButton>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      ) : (
        <Grid container spacing={2}>
          {filteredDoctors.map((doctor: Doctor) => (
            <Grid item xs={12} sm={6} md={4} key={doctor.id}>
              <Paper sx={{ p: 2, overflowWrap: 'anywhere' }}>
                <Box display="flex" alignItems="center" mb={2}>
                  <Avatar
                    sx={{ width: 56, height: 56, mr: 2, bgcolor: 'primary.main' }}
                  >
                    {doctor.name?.charAt(0) || '?'}
                  </Avatar>
                  <Box>
                    <Typography variant="h6">{doctor.name}</Typography>
                    <Typography variant="body2" color="text.secondary">
                      {doctor.title || '—'} - {doctor.department || '—'}
                    </Typography>
                  </Box>
                </Box>

                <Divider sx={{ my: 1.5 }} />

                <List dense>
                  <ListItem>
                    <ListItemAvatar>
                      <WorkIcon color="primary" fontSize="small" />
                    </ListItemAvatar>
                    <ListItemText
                      primary={uiLabel("专长")}
                      secondary={doctor.specialty || '—'}
                    />
                  </ListItem>
                  <ListItem>
                    <ListItemAvatar>
                      <PhoneIcon color="primary" fontSize="small" />
                    </ListItemAvatar>
                    <ListItemText
                      primary={uiLabel("电话")}
                      secondary={doctor.phone || '—'}
                    />
                  </ListItem>
                  <ListItem>
                    <ListItemAvatar>
                      <PeopleIcon color="primary" fontSize="small" />
                    </ListItemAvatar>
                    <ListItemText
                      primary={uiLabel("管理患者数")}
                      secondary={doctor.patients ?? uiLabel("暂无")}
                    />
                  </ListItem>
                  <ListItem>
                    <ListItemAvatar>
                      <EventIcon color="primary" fontSize="small" />
                    </ListItemAvatar>
                    <ListItemText
                      primary={uiLabel("入职日期")}
                      secondary={doctor.joinDate ?? uiLabel("未知")}
                    />
                  </ListItem>
                </List>

                <Box display="flex" justifyContent="space-between" alignItems="center" mt={2}>
                  <Chip
                    label={doctor.status || uiLabel("未知")}
                    color={getStatusColor(doctor.status)}
                    size="small"
                  />
                    <Typography variant="caption" component="div">{loginLabel(doctor)}</Typography>
                  <IconButton
                    size="small"
                    color="primary"
                    aria-label={uiLabel("查看医生详情") + " · " + doctor.name}
                    onClick={() => handleViewDoctor(doctor)}
                  >
                    <ArrowForwardIosIcon fontSize="small" />
                  </IconButton>
                </Box>
              </Paper>
            </Grid>
          ))}
        </Grid>
      )}

      {/* 医生详情对话框（仅展示真实行数据） */}
      <Dialog sx={formDialogSx} open={detailDialogOpen} onClose={handleCloseDialog} maxWidth="md" fullWidth>
        <DialogTitle>
          <Box display="flex" alignItems="center">
            <Avatar
              sx={{ width: 56, height: 56, mr: 2, bgcolor: 'primary.main' }}
            >
              {selectedDoctor?.name?.charAt(0) || '?'}
            </Avatar>
            <Box>
              <Typography variant="h6">{selectedDoctor?.name}</Typography>
              <Typography variant="body2" color="text.secondary">
                {selectedDoctor?.title} - {selectedDoctor?.department}
              </Typography>
            </Box>
          </Box>
        </DialogTitle>
        <DialogContent>
          {selectedDoctor && <Typography>{uiLabel("人事状态")}：{selectedDoctor.status || "—"} · {loginLabel(selectedDoctor)}</Typography>}
          <Grid container spacing={3}>
            <Grid item xs={12} md={6}>
              <Paper sx={{ p: 2 }}>
                <Typography variant="h6" gutterBottom>{uiLabel("基本信息")}</Typography>
                <Divider sx={{ mb: 2 }} />

                <List dense>
                  <ListItem>
                    <ListItemAvatar>
                      <WorkIcon color="primary" />
                    </ListItemAvatar>
                    <ListItemText
                      primary={uiLabel("专长")}
                      secondary={selectedDoctor?.specialty || '—'}
                    />
                  </ListItem>
                  <ListItem>
                    <ListItemAvatar>
                      <PhoneIcon color="primary" />
                    </ListItemAvatar>
                    <ListItemText
                      primary={uiLabel("电话")}
                      secondary={selectedDoctor?.phone || '—'}
                    />
                  </ListItem>
                  <ListItem>
                    <ListItemText
                      primary={uiLabel("邮箱")}
                      secondary={selectedDoctor?.email || '—'}
                    />
                  </ListItem>
                  <ListItem>
                    <ListItemAvatar>
                      <PeopleIcon color="primary" />
                    </ListItemAvatar>
                    <ListItemText
                      primary={uiLabel("管理患者数")}
                      secondary={selectedDoctor?.patients ?? uiLabel("暂无")}
                    />
                  </ListItem>
                  <ListItem>
                    <ListItemAvatar>
                      <EventIcon color="primary" />
                    </ListItemAvatar>
                    <ListItemText
                      primary={uiLabel("入职日期")}
                      secondary={selectedDoctor?.joinDate ?? uiLabel("未知")}
                    />
                  </ListItem>
                </List>
              </Paper>
            </Grid>

            <Grid item xs={12} md={6}>
              <Paper sx={{ p: 2, height: '100%' }}>
                <Typography variant="h6" gutterBottom>{uiLabel("资质认证")}</Typography>
                <Divider sx={{ mb: 2 }} />

                <List>
                  <ListItem>
                    <ListItemText primary={uiLabel("暂无资质信息")} />
                  </ListItem>
                </List>
              </Paper>
            </Grid>

            <Grid item xs={12}>
              <Paper sx={{ p: 2 }}>
                <Typography variant="h6" gutterBottom>{uiLabel("统计数据")}</Typography>
                <Divider sx={{ mb: 2 }} />

                <Stack direction="row" spacing={2} justifyContent="space-around">
                  <Box textAlign="center">
                    <Typography variant="h4" color="primary">
                      {selectedDoctor?.patients ?? uiLabel("暂无")}
                    </Typography>
                    <Typography variant="body2" color="text.secondary">
                      {uiLabel("当前患者")}
                    </Typography>
                  </Box>
                  <Box textAlign="center">
                    <Typography variant="h4" color="text.disabled">
                      {uiLabel("暂无")}{' '}</Typography>
                    <Typography variant="body2" color="text.secondary">
                      {uiLabel("本月随访")}
                    </Typography>
                  </Box>
                  <Box textAlign="center">
                    <Typography variant="h4" color="text.disabled">
                      {uiLabel("暂无")}{' '}</Typography>
                    <Typography variant="body2" color="text.secondary">
                      {uiLabel("累计病例")}
                    </Typography>
                  </Box>
                </Stack>
              </Paper>
            </Grid>
          </Grid>
        </DialogContent>
        <DialogActions>
          {selectedDoctor && <AccountStatusButton account={selectedDoctor} role="doctor"
            onUpdated={() => { handleCloseDialog(); reload(); }} />}
          <Button onClick={handleCloseDialog}>{uiLabel("关闭")}</Button>
        </DialogActions>
      </Dialog>
      <AccountCreateDialog open={createOpen} title={uiLabel("添加医生")} path="/admin/doctors" role="doctor" onClose={() => setCreateOpen(false)} onCreated={reload} />
    </Box>
  );
};

export default DoctorManagement;
