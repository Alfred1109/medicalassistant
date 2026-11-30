import React from 'react';
import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  Paper,
  Stack,
  Typography,
} from '@mui/material';
import EventNoteIcon from '@mui/icons-material/EventNote';
import { useSelector } from 'react-redux';
import { useNavigate, useSearchParams } from 'react-router-dom';
import type { RootState } from '../../store';
import { apiService } from '../../services/api';
import type { FollowUpRecord } from '../../types/followup';
import { getFollowUpStatusInfo, getFollowUpTypeLabel } from '../../constants/followup';
import { useAsyncResource } from '../../hooks/useAsyncResource';
import { patientClinical } from '../../services/patientClinical';
import { apiErrorMessage } from '../../services/patientErrors';
import { formatAppDate } from '../../utils/dateTime';
import { useInterface } from '../../interface/InterfaceProvider';

// 与通知中心跳转的 /app/follow-ups/:id 共享详情页同一条只读链路：
// 详情由该页面经 GET /health-records/followups/{id} 读取，后端做患者 self 授权。
export function canOpenFollowUpDetail(record: Pick<FollowUpRecord, 'id'> | null | undefined): boolean {
  return typeof record?.id === 'string' && /^[a-f\d]{24}$/i.test(record.id);
}

export function sortFollowUpsByScheduled(records: FollowUpRecord[]): FollowUpRecord[] {
  // 计划时间升序；缺时间的记录（待定）排在最后，不与有时间记录混排。
  return [...records].sort((left, right) => {
    const leftKey = left.scheduled_date || '9999-12-31';
    const rightKey = right.scheduled_date || '9999-12-31';
    return leftKey.localeCompare(rightKey);
  });
}

const PAGE_SIZE = 20;

function FollowUpHistory({ accountId }: { accountId: string }) {
  const { text } = useInterface();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const rawPage = Number(searchParams.get('page'));
  const page = Number.isSafeInteger(rawPage) && rawPage > 0 ? rawPage : 0;
  const load = React.useCallback(async (signal: AbortSignal) => {
    const patientId = await patientClinical.selfId(signal);
    const { data } = await apiService.getFollowUps(patientId, { skip: page * PAGE_SIZE, limit: PAGE_SIZE + 1 }, signal);
    if (!Array.isArray(data)) throw new Error('invalid follow-up response');
    return { records: sortFollowUpsByScheduled(data.slice(0, PAGE_SIZE)), hasNext: data.length > PAGE_SIZE };
  }, [page]);
  const { data, error, loading, reload } = useAsyncResource(load, Boolean(accountId));
  const records = data?.records ?? [];

  return (
    <Paper sx={{ p: { xs: 2, md: 3 }, maxWidth: 850, mx: 'auto' }}>
      <Stack spacing={2}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <EventNoteIcon color="primary" />
          <Typography variant="h5" component="h1">{text('我的随访', 'My follow-ups')}</Typography>
        </Box>
        <Typography variant="body2" color="text.secondary">
          {text('查看医护为你安排的随访。如需调整时间或补填信息，请联系负责的医护人员。', 'View follow-ups arranged by your care team. Contact them to change an appointment or complete missing information.')}
        </Typography>
        {loading && <Box role="status"><CircularProgress size={24} aria-label={text('正在加载随访记录', 'Loading follow-ups')} /></Box>}
        {!!error && <Alert severity="error" action={<Button onClick={reload}>{text('重试', 'Retry')}</Button>}>{apiErrorMessage(error, text('随访记录加载失败', 'Could not load follow-ups'))}</Alert>}
        {data && records.length === 0 && (
          <Alert severity="info">{page > 0 ? text('本页没有随访记录。', 'No follow-ups on this page.') : text('目前没有你的随访记录。', 'You have no follow-up records yet.')}</Alert>
        )}
        {records.map(record => {
          const status = getFollowUpStatusInfo(record.status);
          const statusEnglish: Record<string, string> = { '待安排': 'Pending scheduling', '已计划': 'Scheduled', '待填写': 'Awaiting completion', '待医护审阅': 'Awaiting care-team review', '已完成': 'Completed', '已取消': 'Cancelled', '已错过': 'Missed', '已逾期': 'Overdue', '已失访': 'Lost to follow-up', '已重新安排': 'Rescheduled' };
          const typeEnglish: Record<string, string> = { '电话随访': 'Phone', '线上随访': 'Online', '门诊随访': 'In person', '家庭访视': 'Home visit', '远程监测': 'Remote monitoring', '小组随访': 'Group', '其他': 'Other' };
          return (
            <Box key={record.id} sx={{ border: 1, borderColor: 'divider', borderRadius: 1, p: 2 }}>
              <Stack direction="row" spacing={1} alignItems="center" sx={{ flexWrap: 'wrap' }}>
                <Chip size="small" color={status.color} label={text(status.label, statusEnglish[status.label] || status.label)} />
                <Typography sx={{ flexGrow: 1 }}>{text(getFollowUpTypeLabel(record.follow_up_type), typeEnglish[getFollowUpTypeLabel(record.follow_up_type)] || getFollowUpTypeLabel(record.follow_up_type))}</Typography>
                {canOpenFollowUpDetail(record) && (
                  <Button size="small" onClick={() => navigate(`/app/follow-ups/${record.id}`, { state: { returnTo: `${window.location.pathname}${window.location.search}` } })}>
                    {text('查看详情', 'View details')}
                  </Button>
                )}
              </Stack>
              <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
                {text('计划时间：', 'Scheduled: ')}{formatAppDate(record.scheduled_date, 'minute', { empty: text('待定', 'Not scheduled'), invalid: text('待定', 'Not scheduled'), assumeUtc: true })}
              </Typography>
              {record.description && (
                <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', mt: 0.5 }}>
                  {text('说明：', 'Notes: ')}{record.description}
                </Typography>
              )}
            </Box>
          );
        })}
        {(page > 0 || data?.hasNext) && <Stack direction="row" spacing={2} alignItems="center" justifyContent="center">
          <Button disabled={loading || page === 0} onClick={() => setSearchParams(page > 1 ? { page: String(page - 1) } : {})}>{text('上一页', 'Previous')}</Button>
          <Typography variant="body2">{text(`第 ${page + 1} 页`, `Page ${page + 1}`)}</Typography>
          <Button disabled={loading || !data?.hasNext} onClick={() => setSearchParams({ page: String(page + 1) })}>{text('下一页', 'Next')}</Button>
        </Stack>}
      </Stack>
    </Paper>
  );
}

export default function MyFollowUps() {
  const accountId = useSelector((state: RootState) => state.auth.user?.id) || '';
  return <FollowUpHistory key={accountId} accountId={accountId} />;
}
