import { useEffect, useRef, useState } from 'react';
import { Alert, Button, IconButton, Paper, Stack, TextField, Typography } from '@mui/material';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import { useLocation, useSearchParams } from 'react-router-dom';
import { useSelector } from 'react-redux';
import type { RootState } from '../../store';
import httpClient from '../../services/httpClient';
import { useInterface } from '../../interface/InterfaceProvider';
import PatientDoctorHandoff from '../../components/Communication/PatientDoctorHandoff';

const path = '/patient-assistant/conversation';
interface Message { id: string; role: 'user' | 'assistant'; content: string; plan_version_id?: string }
interface History { messages: Message[]; next_before: string | null }
function Conversation({ version, initialQuestion, onBack }: { initialQuestion:string; version: string; onBack: () => void }) {
  const { text } = useInterface();
  const [messages, setMessages] = useState<Message[]>([]);
  const [before, setBefore] = useState<string | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [input, setInput] = useState(initialQuestion);
  const [attach, setAttach] = useState(Boolean(version));
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const active = useRef<AbortController | null>(null);
  const pending = useRef<{content: string; request_id: string; plan_version_id?: string} | null>(null);

  async function request(action: 'read' | 'older' | 'send') {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setError('');
    try {
      if (action === 'send') {
        const content = input.trim();
        if (!content) return;
        const plan_version_id = attach ? version : undefined;
        if (pending.current?.content !== content || pending.current.plan_version_id !== plan_version_id) {
          pending.current = { content, request_id: crypto.randomUUID(), plan_version_id };
        }
        const { data } = await httpClient.post<{messages: Message[]}>(path + '/messages', pending.current,
          { signal: controller.signal, timeout: 120000 });
        if (controller.signal.aborted) return;
        setMessages(old => [...old.filter(m => !data.messages.some(n => n.id === m.id)), ...data.messages]);
        setInput('');
        pending.current = null;
      } else {
        const { data } = await httpClient.get<History>(path, {
          params: action === 'older' ? { before } : undefined, signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        setMessages(old => action === 'older' ? [...data.messages.filter(m => !old.some(n => n.id === m.id)), ...old] : data.messages);
        setBefore(data.next_before);
        setLoaded(true);
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        const detail = (err as {response?: {data?: {detail?: {message?: string} | string}}}).response?.data?.detail;
        setError((typeof detail === 'string' ? detail : detail?.message) ||
          text('请求失败，请重试或联系医护。', 'Request failed. Retry or contact your care team.'));
      }
    } finally {
      if (active.current === controller) { active.current = null; setBusy(false); }
    }
  }
  useEffect(() => {
    void request('read');
    return () => { active.current?.abort(); active.current = null; };
  }, []);
  const history = useRef<HTMLDivElement>(null);
  const latest = messages[messages.length - 1]?.id;
  useEffect(() => {
    if (history.current) history.current.scrollTop = history.current.scrollHeight;
  }, [latest]);
  return <Stack spacing={1.5} sx={{ p: { xs: 1.5, sm: 2 }, height: '100%' }}>
    <Stack direction="row" alignItems="center" gap={1} flexWrap="wrap">
      <IconButton aria-label={text('返回会话列表', 'Back to conversations')} onClick={onBack} sx={{ display: { md: 'none' } }}>
        <ArrowBackIcon />
      </IconButton>
      <Typography component="h2" variant="subtitle1" sx={{ flexGrow: 1 }}>{text('康复助手', 'Rehabilitation assistant')}</Typography>
      <PatientDoctorHandoff compact />
    </Stack>
    <Stack ref={history} spacing={1.5} sx={{ minHeight: 110, flex: '1 0 110px', overflowY: 'auto' }}>
      {loaded && !messages.length && <Typography color="text.secondary">
        {text('可以问我训练安排或随访准备。对话不会自动发给医护。', 'Ask about training or follow-ups. Chats are not automatically shared with clinicians.')}
      </Typography>}
      {busy && <Typography role="status">{text('正在处理…', 'Working…')}</Typography>}
      {!loaded && !busy && <Button onClick={() => void request('read')}>{text('重新读取对话', 'Reload conversation')}</Button>}
      {before && <Button disabled={busy} onClick={() => void request('older')}>{text('查看更早对话', 'Load older messages')}</Button>}
      {messages.map(m => <Paper variant="outlined" key={m.id} sx={{p:1.5, bgcolor: m.role === 'user' ? 'action.selected' : 'background.paper', alignSelf:m.role === 'user' ? 'end':'start', maxWidth:'95%'}}>
        <Typography variant="caption">{m.role === 'user' ? text('我','Me') : text('康复助手','Assistant')}</Typography>
        <Typography sx={{whiteSpace:'pre-wrap', overflowWrap:'anywhere'}}>{m.content}</Typography>
      </Paper>)}
    </Stack>
    {attach && initialQuestion && <Typography variant="body2">{text("助手只引用方案摘要，具体动作要求请向医护确认。","Only a plan summary is shared. Confirm specific instructions with your care team.")}</Typography>}
    {error && <Alert severity="error">{error}</Alert>}
    {attach && <Button disabled={busy} onClick={() => setAttach(false)}>{text('已引用当前发布方案 · 移除', 'Published plan attached · Remove')}</Button>}
    <Typography variant="body2" color="text.secondary">{text('模型服务会处理本次提问和相关对话。请勿输入姓名、证件号或联系方式。', 'The model processes your question and related conversation. Please omit names, ID numbers and contact details.')}</Typography>
    {attach && loaded && !busy && !input && <Stack spacing={1}>
      <Typography variant="body2">{text('仅引用方案的日期、项目类别和日程摘要，不含完整病历。选一个问题，编辑后再发送。','Only plan dates, categories and schedule summaries are shared, not your full record. Choose a draft, then edit and send.')}</Typography>
      <Stack direction="row" flexWrap="wrap" useFlexGap gap={1}>
        {[text('帮我梳理已发布的安排，标出没有说明的时间。','Summarize the published schedule and flag unspecified times.'),
          text('下次随访时，有哪些安排需要向医护确认？','Which arrangements should I confirm with my care team?')].map(question =>
          <Button key={question} variant="outlined" sx={{textAlign:'left'}} onClick={() => {
            setInput(question);
            inputRef.current?.focus();
          }}>{question}</Button>)}
      </Stack>
    </Stack>}
    <TextField inputRef={inputRef} multiline minRows={2} maxRows={5} value={input} disabled={!loaded || busy}
      inputProps={{maxLength:1200}} label={text('向康复助手提问','Ask the rehabilitation assistant')}
      onChange={e => setInput(e.target.value)} />
    <Button variant="contained" disabled={!loaded || busy || !input.trim()} onClick={() => void request('send')}>
      {text('发送','Send')}</Button>
  </Stack>;
}

export default function PatientAssistant({ onBack }: { onBack: () => void }) {
  const user = useSelector((s:RootState) => s.auth.user);
  const [params] = useSearchParams();
  const v = params.get('version') || '';
  const version = /^[a-f0-9]{24}$/i.test(v) ? v : '';
  const { state } = useLocation();
  const initialQuestion = version && state?.actorId === user?.id && state?.version === version && typeof state.actionName === 'string'
    ? '关于「' + state.actionName.slice(0, 150) + '」，有哪些通用注意事项需要向医护确认？' : '';
  return user?.role === 'patient' ? <Conversation initialQuestion={initialQuestion} onBack={onBack} key={user.id + ':' + version} version={version}/> : null;
}
