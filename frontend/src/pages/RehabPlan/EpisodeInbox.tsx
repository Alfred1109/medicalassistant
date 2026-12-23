import { useCallback, useState, useRef, useLayoutEffect } from 'react';
import { Alert, Box, Button, Divider, Stack, Typography } from '@mui/material';
import { Link, useNavigate } from 'react-router-dom';
import { useAsyncResource } from '../../hooks/useAsyncResource';
import { useInterface } from '../../interface/InterfaceProvider';
import api from '../../services/httpClient';

import Episode from './Episode';
import { stageReview } from './CoordinationReview';
import { planStage, type PlanStage } from '../../utils/clinicalNavigation';
import { taskSource } from '../../utils/clinicalTasks';

type Item = {
  digest?: string;
  revision: number;
  owner?: { mine: boolean; name: string; until: string };
  patient_name?: string;
  patient_id: string;
  plan_id: string;
  name: string;
  due: string;
  checked_at: string;
  tasks: string[];
  stages?: PlanStage[];
};

export default function EpisodeInbox({
  embedded = false,
  actor,
  preview = false,
  initialAfter,
}: {
  embedded?: boolean;
  actor: { id: string; role: string };
  preview?: boolean;
  initialAfter?: string;
}) {
  const navigate = useNavigate();
  const {
    text,
    preferences: { language },
  } = useInterface();
  const restoreFocus = useRef<string>();
  const root = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(embedded);
  const [after, setAfter] = useState(initialAfter);
  const source = embedded ? taskSource(actor, preview, 'episode', { after }) : undefined;
  const [reviewed, setReviewed] = useState<{ label: string; current: boolean }>();
  const load = useCallback(
    async (signal: AbortSignal) => {
      const { data } = await api.get<{ items: Item[]; after: string | null }>(
        '/rehabilitation/publications/episode-inbox',
        { signal, params: { after } },
      );
      if (
        !Array.isArray(data?.items) ||
        data.items.some(
          (row) =>
            !row?.patient_id ||
            !row.plan_id ||
            !row.name ||
            !Array.isArray(row.tasks) ||
            !row.tasks.length ||
            row.tasks.some((task) => typeof task !== 'string' || !task.trim()),
        ) ||
        (data.after != null && !/^[0-9a-f]{24}$/.test(data.after))
      )
        throw Error();
      return data;
    },
    [after],
  );
  const { data, loading, reload, error } = useAsyncResource(load, open);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState('');
  useLayoutEffect(() => {
    const id = restoreFocus.current;
    if (!id || loading || saving || !root.current) return;
    restoreFocus.current = undefined;
    const buttons = Array.from(root.current.querySelectorAll<HTMLButtonElement>('button[data-plan]'));
    const target =
      buttons.find((button) => button.dataset.plan === id) ??
      root.current.querySelector<HTMLButtonElement>('[data-refresh]');
    if (document.activeElement === document.body) target?.focus();
  }, [data, loading, saving]);
  async function take(item: Item) {
    if (saving) return;
    setSaving(true);
    setFailure('');
    try {
      const { data: receipt } = await api.post<{ revision: number }>(
        '/rehabilitation/publications/plans/' + encodeURIComponent(item.plan_id) + '/episode/task',
        {
          action: item.owner ? 'release' : 'claim',
          digest: item.digest,
          revision: item.revision,
        },
      );
      if (receipt?.revision !== item.revision + 1) throw Error('Assignment changed');
    } catch {
      setFailure(
        text(
          '领取状态或依据可能已变化，已重新读取，请核对。',
          'The assignment may have changed. Check the refreshed list.',
        ),
      );
    } finally {
      restoreFocus.current = item.plan_id;
      setSaving(false);
      reload();
    }
  }
  return (
    <Box ref={root}>
      {!embedded && (
        <Button
          variant="outlined"
          aria-expanded={open}
          onClick={() => {
            setOpen(!open);
            setAfter(undefined);
          }}
        >
          {open
            ? text('收起随访待办', 'Hide follow-up tasks')
            : text('查看跨患者随访待办', 'View follow-up tasks across patients')}
        </Button>
      )}
      {open && (
        <Stack spacing={1.5} sx={{ mt: 2, overflowWrap: 'anywhere' }}>
          {preview ? (
            <Typography variant="body2" color="text.secondary">
              {text(
                '仅展示前两份未核对清单，按方案查看最新依据。',
                'First two pending checklists. Open a plan for current evidence.',
              )}
            </Typography>
          ) : (
            <Typography variant="body2">
              {text(
                '仅显示已开启跟踪且未核对的清单。约每 5 分钟检查一次，进入方案后以最新资料为准。',
                'Unreviewed checklists for active tracking only. Checked about every 5 minutes. Open the plan for current information.',
              )}
            </Typography>
          )}
          {reviewed && data && (
            <Alert severity={reviewed.current ? 'success' : 'warning'} onClose={() => setReviewed(undefined)}>
              {reviewed.label}：
              {reviewed.current
                ? text(
                    '已核实本次清单记录，不代表训练或随访完成。',
                    'Checklist verified, not training or follow-up completion.',
                  )
                : text('已收到回执，请核对最新依据。', 'Receipt received. Check current evidence.')}
            </Alert>
          )}
          {failure && <Alert severity="warning">{failure}</Alert>}
          {loading && <Typography role="status">{text('正在读取待办…', 'Loading tasks…')}</Typography>}
          {!!error && (
            <Alert severity="error">
              {text('待办加载失败，请刷新重试。', 'Could not load tasks. Refresh to retry.')}
            </Alert>
          )}
          {data && !data.items.length && (
            <Typography>{text('本页没有可查看的待办。', 'No tasks on this page.')}</Typography>
          )}
          {data?.items.slice(0, preview ? 2 : undefined).map((item) => {
            const stages = Array.isArray(item.stages)
              ? [...new Set(item.stages.filter(stage => planStage(stage) === stage))] : [];
            const state = source?.(item.patient_id, item.plan_id);
            const params = new URLSearchParams({ patientId: item.patient_id, planId: item.plan_id });
            return (
              <Box key={item.patient_id + ':' + item.plan_id} component="article" sx={{ minWidth: 0 }}>
                <Divider sx={{ mb: 1 }} />
                <Typography
                  component={preview ? 'h4' : 'h3'}
                  variant="subtitle1"
                  fontWeight={700}
                  sx={{ textWrap: 'balance' }}
                >
                  {item.patient_name || text('姓名未记录', 'Name unavailable')} · {item.name}
                </Typography>
                <Typography variant="body2" color="text.secondary">
                  {text('患者编号', 'Patient ID')} {item.patient_id}
                </Typography>
                <Typography variant="body2" color="text.secondary">
                  {text('复核日期', 'Review due')} {item.due} · {text('检查于', 'Checked')}{' '}
                  {new Date(item.checked_at).toLocaleString(language)}
                </Typography>
                <Box component="ul" sx={{ my: 1, pl: 2.5, borderLeft: 3, borderColor: 'primary.main', py: 0.5 }}>
                  {item.tasks.map((task) => (
                    <Typography component="li" key={task} variant="body2">
                      {task}
                    </Typography>
                  ))}
                </Box>
                {stages.length > 0 && (
                  <Stack direction="row" gap={1} flexWrap="wrap" mb={1}
                    role="group" aria-label={text('待核对环节', 'Stages to review')}>
                    {stages.map(stage => (
                      <Button key={stage} component={Link} state={state}
                        to={'/app/rehab-plans?' + params + '&stage=' + stage}
                        variant="outlined" sx={{ minHeight: 44 }}>
                        {text(stageReview[stage].label, stage)}
                      </Button>
                    ))}
                  </Stack>
                )}
                {item.owner && (
                  <Typography variant="body2">
                    {text('领取人：', 'Claimed by: ')}
                    {item.owner.mine ? text('我', 'Me') : item.owner.name} · {text('至 ', 'until ')}
                    {new Date(item.owner.until).toLocaleTimeString()}
                  </Typography>
                )}
                <Stack
                  direction="row"
                  flexWrap="wrap"
                  useFlexGap
                  gap={0.5}
                  alignItems="center"
                  sx={{ '& .MuiButton-root': { minHeight: 44 } }}
                >
                  {embedded && (
                    <Episode
                      planId={item.plan_id}
                      patientId={item.patient_id}
                      doctor={actor.role === 'doctor'}
                      disabled={saving}
                      contextLabel={(item.patient_name || item.patient_id) + ' · ' + item.name}
                      identity={text('患者编号：', 'Patient ID: ') + item.patient_id}
                      onSaved={reload}
                      onStage={(stage) => navigate('/app/rehab-plans?' + params + '&stage=' + stage, { state })}
                      task={{
                        label: text('AI 协作与清单核对', 'AI & checklist'),
                        onReviewed: (current) => {
                          restoreFocus.current = item.plan_id;
                          setReviewed({ label: (item.patient_name || item.patient_id) + ' · ' + item.name, current });
                          reload();
                        },
                      }}
                    />
                  )}
                  {!preview && item.digest && (!item.owner || item.owner.mine) && (
                    <Button data-plan={item.plan_id} disabled={saving} onClick={() => take(item)}>
                      {item.owner ? text('释放待办', 'Release') : text('领取 30 分钟', 'Claim for 30 minutes')}
                    </Button>
                  )}
                  <Button
                    component={Link}
                    variant={embedded ? 'text' : 'outlined'}
                    state={state}
                    to={'/app/rehab-plans?' + params}
                  >
                    {text('打开方案', 'Open plan')}
                  </Button>
                </Stack>
              </Box>
            );
          })}
          <Box>
            <Button
              data-refresh
              disabled={loading || saving}
              onClick={() => {
                setFailure('');
                setReviewed(undefined);
                after ? setAfter(undefined) : reload();
              }}
            >
              {after ? text('返回首页', 'First page') : text('刷新待办', 'Refresh')}
            </Button>
            {!preview && data?.after && (
              <Button
                disabled={saving}
                onClick={() => {
                  setFailure('');
                  setReviewed(undefined);
                  setAfter(data.after!);
                }}
              >
                {text('下一批', 'Next page')}
              </Button>
            )}
          </Box>
        </Stack>
      )}
    </Box>
  );
}
