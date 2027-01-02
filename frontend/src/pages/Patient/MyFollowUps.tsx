import WorkspaceHeading from '../../components/common/WorkspaceHeading';
import EmptyState from '../../components/common/EmptyState';
import React from 'react';
import {
  Alert,
  Box,
  Button,
  Chip,
  Paper,
  Skeleton,
  Stack,
  Tab,
  Tabs,
  Typography,
} from '@mui/material';
import EventNoteIcon from '@mui/icons-material/EventNote';
import { useSelector } from 'react-redux';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import type { RootState } from '../../store';
import { apiService } from '../../services/api';
import type { FollowUpRecord } from '../../types/followup';
import { getFollowUpStatusInfo, getFollowUpTypeLabel, patientFollowUpStatuses } from '../../constants/followup';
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
  const location = useLocation();
  const focusId = location.state?.followUpId;
  const focusTarget = React.useRef<HTMLButtonElement>(null);
  const [searchParams, setSearchParams] = useSearchParams();
  const filter = searchParams.get('status');
  const statusTab = filter === 'pending' || filter === 'completed' ? filter : 'all';
  const queryFor = (status: string, offset: number) => new URLSearchParams({
    ...(status !== 'all' && { status }),
    ...(offset > 0 && { page: String(offset) }),
  });
  const rawPage = Number(searchParams.get('page'));
  const page = Number.isSafeInteger(rawPage) && Number.isSafeInteger(rawPage * PAGE_SIZE) && rawPage > 0 ? rawPage : 0;
  const load = React.useCallback(async (signal: AbortSignal) => {
    const patientId = await patientClinical.selfId(signal);
    const { data } = await apiService.getFollowUps(patientId, {
      skip: page * PAGE_SIZE, limit: PAGE_SIZE + 1,
      ...(statusTab !== 'all' && { status: patientFollowUpStatuses(statusTab) }),
    }, signal);
    if (!Array.isArray(data) || data.some(record => record?.patient_id !== patientId)) throw new Error('invalid follow-up response');
    return { records: sortFollowUpsByScheduled(data.slice(0, PAGE_SIZE)), hasNext: data.length > PAGE_SIZE };
  }, [page, statusTab]);
  const { data, error, loading, reload } = useAsyncResource(load, Boolean(accountId));
  React.useEffect(() => {
    if (data && focusTarget.current) {
      focusTarget.current.focus({preventScroll:true});
      focusTarget.current.scrollIntoView({block:'center'});
    }
  }, [data, focusId]);
  const visibleRecords = data?.records ?? [];
  const query = queryFor(statusTab, page).toString();
  const returnTo = '/app/patient/follow-ups' + (query ? '?' + query : '');

  return (
    <Paper sx={{ p: { xs: 2, md: 3 } }}>
      <Stack spacing={2}>
        <WorkspaceHeading icon={<EventNoteIcon color="primary" />} title={text('我的随访', 'My follow-ups')} mb={0} />
        <Tabs variant="fullWidth" aria-label={text('随访状态', 'Follow-up status')} value={statusTab} onChange={(_e, next: 'all' | 'pending' | 'completed') => setSearchParams(queryFor(next, 0))} sx={{ borderBottom: 1, borderColor: 'divider', '& .MuiTab-root': { minWidth: 0, px: 0.5 } }}>
          <Tab value="all" label={text('全部', 'All')} />
          <Tab value="pending" label={text('待随访', 'Pending')} />
          <Tab value="completed" label={text('已完成', 'Completed')} />
        </Tabs>
        {loading && (
          <Stack spacing={1.25} role="status" aria-label={text('正在加载随访记录', 'Loading follow-ups')}>
            <Skeleton variant="rounded" height={72} sx={{ borderRadius: 'var(--radius-inset)' }} />
            <Skeleton variant="rounded" height={72} sx={{ borderRadius: 'var(--radius-inset)' }} />
            <Skeleton variant="rounded" height={72} sx={{ borderRadius: 'var(--radius-inset)' }} />
          </Stack>
        )}
        {!!error && <Alert severity="error" action={<Button onClick={reload}>{text('重试', 'Retry')}</Button>}>{apiErrorMessage(error, text('随访记录加载失败', 'Could not load follow-ups'))}</Alert>}
        {data && visibleRecords.length === 0 && (
          <EmptyState
            icon={<EventNoteIcon />}
            title={page > 0 ? text('本页暂无随访记录', 'No follow-ups on this page') : text('暂无随访安排', 'No follow-up records yet')}
            description={text('医护为您安排随访后，时间与提醒会显示在这里。', 'Scheduled follow-ups from your care team will appear here.')}
          />
        )}
        {visibleRecords.map(record => {
          const status = getFollowUpStatusInfo(record.status);
          const statusEnglish: Record<string, string> = { '待安排': 'Pending scheduling', '已计划': 'Scheduled', '待填写': 'Awaiting completion', '待医护审阅': 'Awaiting care-team review', '已完成': 'Completed', '已取消': 'Cancelled', '已错过': 'Missed', '已逾期': 'Overdue', '已失访': 'Lost to follow-up', '已重新安排': 'Rescheduled' };
          const typeEnglish: Record<string, string> = { '电话随访': 'Phone', '线上随访': 'Online', '门诊随访': 'In person', '家庭访视': 'Home visit', '远程监测': 'Remote monitoring', '小组随访': 'Group', '其他': 'Other' };
          return (
            <Box key={record.id} sx={{ bgcolor: 'action.hover', borderRadius: 'var(--radius-inset)', p: 2 }}>
              <Stack direction="row" spacing={1} alignItems="center" sx={{ flexWrap: 'wrap' }}>
                <Chip size="small" color={status.color} label={text(status.label, statusEnglish[status.label] || status.label)} />
                <Typography sx={{ flexGrow: 1 }}>{text(getFollowUpTypeLabel(record.follow_up_type), typeEnglish[getFollowUpTypeLabel(record.follow_up_type)] || getFollowUpTypeLabel(record.follow_up_type))}</Typography>
                {canOpenFollowUpDetail(record) && (
                  <Button ref={record.id === focusId ? focusTarget : undefined} size="small" onClick={() => navigate(`/app/follow-ups/${record.id}`, { state: { returnTo } })}>
                    {text('查看详情', 'View details')}
                  </Button>
                )}
              </Stack>
              <Box sx={{ mt: 1.25, px: 1.5, py: 1, borderRadius: 'var(--radius-control)', bgcolor: 'var(--rehab-butter-soft)', color: 'var(--rehab-butter)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 1 }}>
                <Typography variant="body2" fontWeight={700}>{text('计划时间', 'Scheduled')}</Typography>
                <Typography variant="body2" fontWeight={700}>
                  {formatAppDate(record.scheduled_date, 'minute', { empty: text('待定', 'Not scheduled'), invalid: text('待定', 'Not scheduled'), assumeUtc: true })}
                </Typography>
              </Box>
              {record.description && (
                <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', mt: 0.5 }}>
                  {text('说明：', 'Notes: ')}{record.description}
                </Typography>
              )}
            </Box>
          );
        })}
        {(page > 0 || data?.hasNext) && <Stack direction="row" spacing={2} alignItems="center" justifyContent="center">
          <Button disabled={loading || page === 0} onClick={() => setSearchParams(queryFor(statusTab, page - 1))}>{text('上一页', 'Previous')}</Button>
          <Typography variant="body2">{text(`第 ${page + 1} 页`, `Page ${page + 1}`)}</Typography>
          <Button disabled={loading || !data?.hasNext} onClick={() => setSearchParams(queryFor(statusTab, page + 1))}>{text('下一页', 'Next')}</Button>
        </Stack>}
      </Stack>
    </Paper>
  );
}

export default function MyFollowUps() {
  const accountId = useSelector((state: RootState) => state.auth.user?.id) || '';
  return <FollowUpHistory key={accountId} accountId={accountId} />;
}
