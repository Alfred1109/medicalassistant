import { useInterface } from '../../interface/InterfaceProvider';
import WorkspaceHeading from '../../components/common/WorkspaceHeading';
import React, { useState, useEffect, useMemo } from 'react';
import { Link } from 'react-router-dom';
import {
  Alert,
  Box,
  Typography,
  Button,
  Paper,
  Grid,
  Chip,
  FormControl,
  Select,
  MenuItem,
  Divider,
  CircularProgress,
  SelectChangeEvent,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Stack,
  TextField,
} from '@mui/material';
import AddIcon from '@mui/icons-material/Add';
import LocalOfferIcon from '@mui/icons-material/LocalOffer';
import { type ChipProps } from '@mui/material';
import apiClient from '../../services/api';
import { apiErrorMessage } from '../../services/patientErrors';

// 标签数据和维护操作均通过管理员接口持久化。
interface TagRow {
  id?: string | number;
  name?: string;
  category?: string;
  color?: string;
  patient_count?: number;
}

const COLOR_OPTIONS: { value: string; label: string; chipColor: ChipProps['color'] }[] = [
  { value: 'primary', label: '主色', chipColor: 'primary' },
  { value: 'info', label: '蓝色（信息）', chipColor: 'info' },
  { value: 'success', label: '绿色（正常）', chipColor: 'success' },
  { value: 'warning', label: '橙色（关注）', chipColor: 'warning' },
  { value: 'error', label: '红色（高风险）', chipColor: 'error' },
  { value: 'secondary', label: '辅助色', chipColor: 'secondary' },
  { value: 'default', label: '灰色（默认）', chipColor: 'default' },
];

function tagChipColor(value?: string): ChipProps['color'] {
  switch (value) {
    case 'primary': case 'secondary': case 'info': case 'success': case 'warning': case 'error':
      return value;
    default:
      return 'default';
  }
}

const TagManagement: React.FC = () => {
  const { label: uiLabel } = useInterface();
  const [isLoading, setIsLoading] = useState(true);
  const [tags, setTags] = useState<TagRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [currentCategory, setCurrentCategory] = useState('全部');
  const [reloadKey, setReloadKey] = useState(0);
  const [createOpen, setCreateOpen] = useState(false);
  const [tagName, setTagName] = useState('');
  const [tagCategory, setTagCategory] = useState('');
  const [tagColor, setTagColor] = useState('primary');
  const [actionError, setActionError] = useState('');

  useEffect(() => {
    let cancelled = false;

    const fetchTags = async () => {
      setIsLoading(true);
      setError(null);

      try {
        const response = await apiClient.get('/admin/tags');
        if (!cancelled) {
          setTags(Array.isArray(response.data) ? response.data : []);
        }
      } catch (err: any) {
        if (!cancelled) {
          const errorMessage = err.response
            ? `获取标签数据失败: ${err.response.status} ${err.response.statusText || ''}${err.response.data?.detail ? ` (${err.response.data.detail})` : ''}`
            : `获取标签数据失败: ${err.message || '未知错误'}`;
          setError(errorMessage);
        }
      } finally {
        if (!cancelled) {
          setIsLoading(false);
        }
      }
    };

    fetchTags();
    return () => {
      cancelled = true;
    };
  }, [reloadKey]);

  // 标签类别从真实数据中提取
  const allCategories = useMemo(() => {
    const categories = Array.from(new Set(tags.map(tag => tag.category).filter(Boolean)));
    return ['全部', ...categories];
  }, [tags]);

  // 根据当前选择的类别筛选标签
  const filteredTags = useMemo(
    () =>
      currentCategory === '全部'
        ? tags
        : tags.filter(tag => tag.category === currentCategory),
    [tags, currentCategory]
  );

  const handleCategoryChange = (event: SelectChangeEvent<string>) => {
    setCurrentCategory(event.target.value);
  };

  // 加载中
  if (isLoading && tags.length === 0) {
    return (
      <Box display="flex" justifyContent="center" alignItems="center" height="300px">
        <CircularProgress />
        <Typography variant="body1" sx={{ ml: 2 }}>
          {uiLabel("标签数据加载中...")}
        </Typography>
      </Box>
    );
  }

  // 加载失败：真实错误状态 + 重试
  if (error && tags.length === 0) {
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
      <WorkspaceHeading title={uiLabel("标签管理")}>
        <Button variant="outlined" component={Link} to="/app/admin/patients">
          去患者管理打标
        </Button>
        <Button variant="contained" color="primary" startIcon={<AddIcon />} onClick={() => setCreateOpen(true)}>
          {uiLabel("添加标签")}
        </Button>
      </WorkspaceHeading>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
        用于患者分层管理（如病种方向、跌倒风险、随访优先级）。在「患者管理」中可为患者勾选标签并按标签筛选。
      </Typography>

      <Paper sx={{ p: { xs: 2, md: 3 }, mb: 3 }}>
        {error && <Typography color="error" role="alert" sx={{ mb: 2 }}>{error}</Typography>}
        {actionError && <Typography color="error" role="alert" sx={{ mb: 2 }}>{actionError}</Typography>}
        {isLoading && <CircularProgress size={20} sx={{ mb: 1 }} />}
        <Box display="flex" alignItems="center" flexWrap="wrap" gap={1} mb={3}>
          <Typography id="tag-category-label" variant="subtitle1">
            {uiLabel("按类别筛选:")}
          </Typography>
          <FormControl variant="outlined" size="small" sx={{ width: { xs: '100%', sm: 200 } }}>
            <Select labelId="tag-category-label" value={currentCategory} onChange={handleCategoryChange}>
              {allCategories.map((category) => (
                <MenuItem key={category} value={category}>
                  {category}
                </MenuItem>
              ))}
            </Select>
          </FormControl>
        </Box>

        <Typography variant="h6" gutterBottom>
          {currentCategory === '全部' ? uiLabel("所有标签") : `${currentCategory} 标签`}
        </Typography>
        <Divider sx={{ mb: 2 }} />

        {filteredTags.length === 0 ? (
          <Box sx={{ p: 4, textAlign: 'center' }}>
            <Typography variant="body1" color="text.secondary">
              {currentCategory === '全部' ? uiLabel('暂无标签数据') : uiLabel('该类别暂时没有标签')}
            </Typography>
          </Box>
        ) : (
          <Grid container spacing={2}>
            {filteredTags.map((tag, index) => (
              <Grid item key={tag.id !== undefined ? tag.id : `tag-${index}`}>
                <Box
                  sx={{
                    display: 'flex',
                    alignItems: 'center',
                    bgcolor: 'var(--rehab-surface-lowest)',
                    boxShadow: '0 1px 2px color-mix(in srgb, var(--rehab-ink) 4%, transparent)',
                    borderRadius: 'var(--radius-control)',
                    p: 1,
                    '&:hover': {
                      boxShadow: 1,
                    },
                  }}
                >
                  <Chip
                    icon={<LocalOfferIcon />}
                    label={tag.name || '未命名标签'}
                    color={tagChipColor(tag.color)}
                    sx={theme => {
                      const hex = tag.color && /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(tag.color) ? tag.color : undefined;
                      return { mr: 1, ...(hex && { backgroundColor: hex, color: theme.palette.getContrastText(hex),
                        '& .MuiChip-icon': { color: 'inherit' } }) };
                    }}
                  />
                  <Typography variant="caption" color="text.secondary" sx={{ ml: 0.5, mr: 1.5 }}>
                    {tag.category || '—'}
                  </Typography>
                  {tag.name && (
                    <Button
                      size="small"
                      component={Link}
                      to={`/app/admin/patients?tag=${encodeURIComponent(tag.name)}`}
                      sx={{ mr: 0.5, minWidth: 0 }}
                    >
                      {tag.patient_count ?? 0} 人
                    </Button>
                  )}
                  {tag.id !== undefined && <Button size="small" color="error" onClick={async () => {
                    setActionError('');
                    try { await apiClient.delete(`/admin/tags/${tag.id}`); setReloadKey(key => key + 1); }
                    catch (failure: any) { setActionError(apiErrorMessage(failure, '标签删除失败，请重试。')); }
                  }}>{uiLabel("删除")}</Button>}
                </Box>
              </Grid>
            ))}
          </Grid>
        )}
      </Paper>
      <Dialog open={createOpen} onClose={() => setCreateOpen(false)} maxWidth="xs" fullWidth>
        <DialogTitle>{uiLabel("添加标签")}</DialogTitle>
        <DialogContent dividers>
          <Stack spacing={2} sx={{ pt: 0.5 }}>
            {actionError && <Alert severity="error">{actionError}</Alert>}
            <TextField required autoFocus inputProps={{ maxLength: 40 }} fullWidth label={uiLabel("名称")} placeholder="例如：高跌倒风险" value={tagName} onChange={event => setTagName(event.target.value)} />
            <TextField required inputProps={{ maxLength: 40 }} fullWidth label={uiLabel("类别")} placeholder="例如：风险等级 / 病种方向" value={tagCategory} onChange={event => setTagCategory(event.target.value)} />
            <Box>
              <Typography variant="caption" color="text.secondary" display="block" mb={1}>
                标签颜色
              </Typography>
              <Stack direction="row" spacing={0.75} flexWrap="wrap" useFlexGap>
                {COLOR_OPTIONS.map(option => (
                  <Chip
                    key={option.value}
                    label={option.label}
                    color={option.chipColor}
                    variant={tagColor === option.value ? 'filled' : 'outlined'}
                    size="small"
                    clickable
                    onClick={() => setTagColor(option.value)}
                  />
                ))}
              </Stack>
            </Box>
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setCreateOpen(false)}>{uiLabel("取消")}</Button>
          <Button variant="contained" disabled={!tagName.trim() || !tagCategory.trim()} onClick={async () => {
            setActionError('');
            try {
              await apiClient.post('/admin/tags', { name: tagName.trim(), category: tagCategory.trim(), color: tagColor });
              setTagName(''); setTagCategory(''); setTagColor('primary'); setCreateOpen(false); setReloadKey(key => key + 1);
            } catch (failure: any) {
              const duplicate = failure.response?.data?.detail?.code === 'TAG_EXISTS';
              setActionError(duplicate ? '该类别下已有同名标签。' : apiErrorMessage(failure, '标签保存失败，请检查名称和类别后重试。'));
            }
          }}>{uiLabel("保存")}</Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
};

export default TagManagement;
