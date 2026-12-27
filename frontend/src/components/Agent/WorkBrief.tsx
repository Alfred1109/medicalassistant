import { lazy, Suspense, useRef, useState } from 'react';
import { Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle, MenuItem, Stack, TextField, Typography } from '@mui/material';
import { AutoAwesomeOutlined } from '@mui/icons-material';
import { useAsyncResource } from '../../hooks/useAsyncResource';
import { useInterface } from '../../interface/InterfaceProvider';
import { loadAgentCatalog } from '../../services/agentCatalog';
import { Link } from 'react-router-dom';
import http from '../../services/httpClient';

// Keep the parser off the dashboard path. If its chunk fails the original answer remains readable, never HTML.
const MarkdownRenderer = lazy(() => import('../Common/MarkdownRenderer').catch(() => ({
  default: ({ content }: { content: string; textOnlyLinks?: boolean }) =>
    <Typography sx={{ whiteSpace: 'pre-wrap' }}>{content}</Typography>,
})));

type Props = {
  taskPath?: string;
  scope: 'admin' | 'doctor' | 'health_manager';
  // No free text, patient objects, clinical readings or task identifiers cross this boundary.
  facts: Partial<Record<'applications' | 'returned' | 'sync' | 'answers' | 'overdue' | 'review' | 'training', number | boolean | null>>;
};

export default function WorkBrief({ scope, facts, taskPath }: Props) {
  const { text } = useInterface();
  const labels = {
    applications: text('待审接入申请', 'Access requests'), returned: text('退回材料', 'Returned materials'),
    sync: text('同步需关注', 'Sync needs attention'), answers: text('答卷需核对', 'Reconciliation needed'),
    overdue: text('逾期随访', 'Overdue visits'), review: text('随访待审', 'Visits awaiting review'),
    training: text('训练待核验', 'Training awaiting verification'),
  };
  const lines = (Object.keys(labels) as (keyof typeof labels)[]).flatMap(key => {
    if (!(key in facts)) return [];
    const value = facts[key];
    const detail = typeof value === 'boolean' ? (value ? text('是','Yes') : text('否','No'))
      : typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? String(value) : text('未知','Unknown');
    return [labels[key] + ': ' + detail];
  });
  if (!Object.values(facts).some(value => value != null)) return null;
  const topic = scope === 'admin' ? text('运营核对','Operations') : scope === 'doctor'
    ? text('临床交班','Clinical handoff') : text('随访交接','Visit handoff');
  const query = [topic, ...lines, text(
    '仅根据以上工作台汇总，列出交接时需核对的事项和信息缺口。未知不等于零，不合并不同口径，不推断患者风险，不给出诊疗意见，不宣称已经执行。',
    'Use only these dashboard aggregates. List handoff checks and gaps. Unknown is not zero. Do not add different units, infer risks, give medical advice or claim actions were taken.',
  )].join('\n');
  // Refreshes replace the entire draft, never an answer based on different facts.
  return <BriefDialog key={query} query={query} taskPath={taskPath} />;
}

function BriefDialog({ query, taskPath }: {query:string; taskPath?:string}) {
  const {text} = useInterface();
  const [open,setOpen] = useState(false);
  const assistants = useAsyncResource(loadAgentCatalog, open);
  const [id,setId] = useState('');
  const [busy,setBusy] = useState(false);
  const [answer,setAnswer] = useState('');
  const [failure,setFailure] = useState('');
  const sending = useRef(false);
  const title = text('AI 交接摘要','AI handoff');
  const send = async () => {
    if (sending.current || !id || !assistants.data?.some(a => a._id === id)) return;
    sending.current = true;
    setBusy(true);
    setFailure('');
    try {
      const {data} = await http.post('/agents/' + id + '/query', {query}, {timeout:60000});
      if (data?.metadata?.agent_id !== id || typeof data.response !== 'string' || !data.response.trim())
        throw Error('Unexpected reply');
      setAnswer(data.response);
    } catch {
      setFailure(text('未能确认生成结果。请求可能已被处理，系统不会自动重发。请按原始队列交接。',
        'No confirmed reply. The request may have been processed. No automatic retry. Use the source queues.'));
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };
  const close = () => {
    if (sending.current) return;
    setOpen(false); setId(''); setAnswer(''); setFailure('');
  };
  return <>
    <Button variant="text" size="small" onClick={() => setOpen(true)} startIcon={<AutoAwesomeOutlined />} sx={{minHeight:44}}>{title}</Button>
    <Dialog open={open} onClose={close} fullWidth maxWidth="sm">
      <DialogTitle>{title}</DialogTitle>
      <DialogContent dividers>
        <Stack spacing={2}>
          <Typography variant="body2">{text('以下是即将发给所选助手的全部提问。提问可能由外部模型处理，系统会保存问答记录。不会自动处置任务。',
            'This is the full question. An external model may process it and the system records the exchange. No tasks will be changed.')}</Typography>
          <Typography sx={{whiteSpace:'pre-wrap',overflowWrap:'anywhere',bgcolor:'action.hover',p:1.5}}>{query}</Typography>
          {assistants.loading && <Typography role="status">{text('正在读取助手…','Loading assistants…')}</Typography>}
          {!!assistants.error && <Alert severity="warning" action={<Button onClick={assistants.reload}>{text('重试','Retry')}</Button>}>
            {text('无法读取助手列表。','Assistant list unavailable.')}</Alert>}
          {assistants.data?.length === 0 && <Alert severity="info">{text('没有可用助手，请按上方汇总核对。','No assistant available. Use the summary above.')}</Alert>}
          {!!assistants.data?.length && <TextField select label={text('选择助手','Choose assistant')} value={id}
            disabled={busy || !!answer} onChange={event => setId(event.target.value)}>
            {assistants.data.map(agent => <MenuItem key={agent._id} value={agent._id}>{agent.name}</MenuItem>)}
          </TextField>}
          {failure && <Alert severity="warning">{failure}</Alert>}
          {answer && <DraftAnswer title={text('AI 候选 · 请与原始队列核对','AI draft · verify against source queues')} answer={answer} />}
        </Stack>
      </DialogContent>
      <DialogActions sx={{ flexWrap: 'wrap' }}>
        {answer && taskPath && <>
          <Button component={Link} to={taskPath + '?queue=training'}>{text('核对训练','Check training')}</Button>
          <Button component={Link} to={taskPath + '?queue=followups'}>{text('核对随访','Check visits')}</Button>
        </>}
        <Button autoFocus disabled={busy} onClick={close}>{text('返回工作台','Back to workspace')}</Button>
        {!answer && <Button variant="contained" disabled={busy || !id} onClick={() => void send()}>
          {busy ? text('生成中…','Generating…') : failure ? text('重新发送','Send again') : text('确认发送','Confirm and send')}
        </Button>}
      </DialogActions>
    </Dialog>
  </>;
}

function DraftAnswer({title,answer}:{title:string; answer:string}) {
  return <Stack role="status" spacing={1} sx={{overflowWrap:'anywhere'}}>
    <Typography fontWeight={700}>{title}</Typography>
    <Suspense fallback={<Typography sx={{ whiteSpace: 'pre-wrap' }}>{answer}</Typography>}>
      <MarkdownRenderer textOnlyLinks content={answer} />
    </Suspense>
  </Stack>;
}
