import { useCallback } from 'react';
import { Alert, Box, Button, Stack, Typography } from '@mui/material';
import { Link, useSearchParams } from 'react-router-dom';
import { useInterface } from '../../interface/InterfaceProvider';
import { useAsyncResource } from '../../hooks/useAsyncResource';
import { rehabReports, type PreparationItem } from '../../services/rehabReports';
import { careDestinations, careRouteState, preparationAction } from '../../utils/clinicalNavigation';
import { taskSource } from '../../utils/clinicalTasks';
import TaskGroupHeader, { TaskGroupLink } from './TaskGroupHeader';

type Actor = { role: string; id: string };

function validStep(item: PreparationItem, role: string) {
  return !!item && typeof item.patient_id === 'string' && !!item.patient_id &&
    typeof item.patient_name === 'string' && !!item.patient_name &&
    (['chart', 'assess', 'create'].includes(item.step) ||
      (item.step === 'intake' && role === 'doctor') ||
      (item.step === 'draft' && typeof item.plan_id === 'string' && /^[\w-]{1,128}$/.test(item.plan_id)));
}

export default function PreparationQueue({ actor, preview, taskPath }: {
  actor: Actor; preview: boolean; taskPath: string;
}) {
  const { text } = useInterface();
  const [search] = useSearchParams();
  const number = Number(search.get('page'));
  const limit = preview ? 3 : 10;
  const page = !preview && Number.isSafeInteger(number * limit) && Number.isInteger(number) && number > 1 ? number : 1;
  const skip = (page - 1) * limit;
  const { data, loading, error, reload } = useAsyncResource(useCallback(async (signal: AbortSignal) => {
    const { data: result } = await rehabReports.preparation(skip, limit, signal);
    if (!Array.isArray(result?.items) || !Number.isSafeInteger(result.total) || result.total < 0 ||
      result.items.length !== Math.min(limit, Math.max(result.total - skip, 0)) ||
      !result.items.every(item => validStep(item, actor.role))) throw Error('Invalid preparation queue');
    return result;
  }, [actor.role, skip, limit]));

  if (preview && data?.total === 0) return null;
  const path = taskPath + '?queue=preparation';
  const origin = taskSource(actor, preview, 'preparation', { page });
  const title = text('入组与方案准备', 'Intake and planning');
  return <Box component="section" aria-label={title}>
    {preview ? (
      <TaskGroupHeader kind="preparation" title={title} count={data?.total}>
        <TaskGroupLink to={path} name={text('全部准备事项','All preparation tasks')} />
      </TaskGroupHeader>
    ) : (
      <Typography variant="subtitle1" component="h3" fontWeight={600}>
        {text('在管患者', 'Patients in care')}{data && ' · ' + data.total}
      </Typography>
    )}
    {loading && <Typography role="status">{text('核对患者进度中…', 'Checking patient progress…')}</Typography>}
    {!!error && <Alert severity="warning" action={<Button onClick={reload}>{text('重试', 'Retry')}</Button>}>
      {text('准备事项读取失败', 'Could not load preparation tasks')}
    </Alert>}
    {data?.items.map((item, index) => {
      const state = careRouteState(actor, item.patient_id, null, undefined, item.step === 'draft'
        ? { planId: item.plan_id, stage: 'basis' } : undefined);
      const [label, href] = preparationAction(item.step, careDestinations(actor.role, item.patient_id, state.planContext), text);
      return <Stack key={item.patient_id} direction="row" alignItems="center" justifyContent="space-between" gap={1}
        sx={{borderTop:preview && index === 0 ? 0 : 1, borderColor:'divider', py:1, overflowWrap:'anywhere'}}>
        <Typography fontWeight={600} sx={{minWidth:0}}>{item.patient_name}</Typography>
        <Button variant={preview ? 'outlined' : 'contained'} size={preview ? 'small' : 'medium'} component={Link} to={href} state={{...state, ...origin(item.patient_id, state.planContext?.planId)}}
          aria-label={label + '：' + item.patient_name} sx={{minHeight:44, maxWidth:'64%', flexShrink:0}}>{label}</Button>
      </Stack>;
    })}
    {data && !data.items.length && <Typography color="text.secondary">
      {page === 1 ? text('暂无准备事项。', 'No preparation tasks.') : text('本页已无事项。', 'No items left on this page.')}
    </Typography>}
    {!preview && data && (page > 1 || data.total > limit) && <Stack direction="row" alignItems="center" gap={1}>
      {page > 1 && <Button component={Link} to={path + '&page=' + Math.min(page - 1, Math.ceil(data.total / limit) || 1)}>{text('上一页','Previous')}</Button>}
      <Typography variant="body2">{text('第 ' + page + ' 页','Page ' + page)}</Typography>
      {skip + limit < data.total && <Button component={Link} to={path + '&page=' + (page + 1)}>{text('下一页','Next')}</Button>}
    </Stack>}
  </Box>;
}
