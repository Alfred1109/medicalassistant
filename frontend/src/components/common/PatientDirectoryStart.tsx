import { useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Alert, Box, Button, ButtonBase, Stack, Typography } from '@mui/material';
import { ChevronRight } from '@mui/icons-material';
import { usePatientDirectory } from '../../hooks/usePatientDirectory';
import type { PatientOption } from '../../hooks/usePatientOptions';
import { useInterface } from '../../interface/InterfaceProvider';

type Props = {
  role: string;
  actorId: string;
  action: string;
  onChoose: (patient: PatientOption) => void;
};

// Only mount on an unscoped entry. Never select the first result on someone's behalf.
export default function PatientDirectoryStart(props: Props) {
  return <Directory key={props.role + ':' + props.actorId} {...props} />;
}

function Directory({ role, actorId, action, onChoose }: Props) {
  const { text } = useInterface();
  const navigate = useNavigate();
  const location = useLocation();
  const position = location.state?.directoryPage;
  const page = position?.role === role && position.actorId === actorId &&
    Number.isSafeInteger(position.page) && position.page > 0 ? position.page : 0;
  const setPage = (next: number) => navigate(location.pathname + location.search + location.hash, {
    replace: true, state: { ...location.state, directoryPage: { role, actorId, page: next } },
  });
  const [expanded, setExpanded] = useState(false);
  const { data, loading, error, reload } = usePatientDirectory(role, actorId, '', page, 6);
  const title = text('授权患者目录', 'Authorized patients');
  return <Box component="section" aria-label={title} aria-busy={loading} sx={{ mt: 2 }}>
    <Stack direction="row" alignItems="center" justifyContent="space-between" gap={1} flexWrap="wrap" mb={1}>
      <Typography component="h2" variant="h6" fontWeight={700}>{title}</Typography>
      <Button size="small" sx={{minHeight:44}} aria-pressed={expanded} onClick={() => setExpanded(!expanded)}>
        {expanded ? text('收起编号', 'Shorten IDs') : text('显示完整编号', 'Show full IDs')}
      </Button>
    </Stack>
    {loading && <Typography role="status">{text('正在读取目录…', 'Loading directory…')}</Typography>}
    {!!error && <Alert severity="warning" action={<Button onClick={reload}>{text('重试','Retry')}</Button>}>
      {text('目录暂时无法加载。请重试或使用上方搜索。', 'Directory unavailable. Retry or search above.')}
    </Alert>}
    {data?.patients.length === 0 && <Typography color="text.secondary">
      {page ? text('本页已无记录，请返回上一页。', 'No records on this page. Go back one page.') :
        text('当前账号暂无可访问的患者。', 'There are no accessible patients for this account.')}
    </Typography>}
    <Box sx={{ bgcolor: 'background.paper', border: 1, borderColor: 'divider', borderRadius: 'var(--radius-panel)', overflow: 'hidden' }}>
      {data?.patients.map(patient => {
        const suffix = patient.id.slice(-6);
        const full = expanded || patient.id.length <= 6 || data.patients.some(other =>
          other.id !== patient.id && other.id.endsWith(suffix));
        return (
          <ButtonBase key={patient.id} onClick={() => onChoose(patient)}
            sx={{ display: 'flex', gap: 1, width: '100%', textAlign: 'left', px: {xs:1.5, sm:2}, py: 1.5,
              '& + &': { borderTop: 1, borderColor: 'divider' }, '&:hover': { bgcolor:'action.hover' } }}>
            <Box component="span" sx={{ flex: 1, minWidth: 0, overflowWrap:'anywhere' }}>
              <Typography component="span" fontWeight={600}>{patient.name || text('未命名患者', 'Unnamed patient')}</Typography>
              <Typography component="span" display="block" variant="body2" color="text.secondary">
                {full ? text('编号 ', 'ID ') + patient.id : text('编号尾号 ', 'ID ending in ') + suffix}
              </Typography>
            </Box>
            <Typography component="span" variant="body2" color="primary" fontWeight={600}
              sx={{ maxWidth:'38%', textAlign:'right', overflowWrap:'anywhere' }}>{action}</Typography>
            <ChevronRight color="primary" fontSize="small" />
          </ButtonBase>
        );
      })}
    </Box>
    {(page > 0 || data?.hasMore) && <Stack direction="row" justifyContent="flex-end" alignItems="center" mt={1} spacing={1}>
      <Typography variant="body2" color="text.secondary" role="status">{text(`第 ${page + 1} 页`, `Page ${page + 1}`)}</Typography>
      <Button sx={{ minHeight:44 }} disabled={!page || loading} onClick={() => setPage(page - 1)}>{text('上一页', 'Previous')}</Button>
      <Button sx={{ minHeight:44 }} disabled={!data?.hasMore || loading} onClick={() => setPage(page + 1)}>{text('下一页', 'Next')}</Button>
    </Stack>}
  </Box>;
}
