import VoiceInput from '../../components/common/VoiceInput';
import ReactMarkdown from 'react-markdown';
import { messageBubble } from '../../components/common/messageBubble';
import { useEffect, useRef, useState } from 'react';
import { Alert, Button, Paper, Stack, TextField, Typography } from '@mui/material';
import { Contact } from '../../components/common/LineIcons';
import { useLocation, useMatch, useSearchParams } from 'react-router-dom';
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
  const standalone = useMatch('/app/patient/assistant');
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
  const empty = loaded && !busy && !error && !messages.length && !before;
  const latest = messages[messages.length - 1]?.id;
  useEffect(() => {
    if (history.current) history.current.scrollTop = history.current.scrollHeight;
  }, [latest]);

  // The textarea grows after a suggestion is inserted. Keep its final size
  // clear of the fixed navigation, including when the keyboard changes the viewport.
  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    let frame: number;
    const reveal = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (document.activeElement !== input) return;
        const viewport = window.visualViewport;
        const bottom = (viewport?.offsetTop ?? 0) + (viewport?.height ?? window.innerHeight);
        const dock = document.querySelector('[data-role-dock]')?.getBoundingClientRect().top ?? bottom;
        const header = document.querySelector('header.MuiAppBar-root')?.getBoundingClientRect().bottom ?? 0;
        const rect = input.getBoundingClientRect();
        if (rect.bottom > Math.min(bottom, dock) - 8 || rect.top < Math.max(header, viewport?.offsetTop ?? 0) + 8) {
          input.scrollIntoView({ block: 'center' });
        }
      });
    };
    const observer = new ResizeObserver(reveal);
    observer.observe(input);
    input.addEventListener('focus', reveal);
    window.visualViewport?.addEventListener('resize', reveal);
    return () => {
      observer.disconnect();
      input.removeEventListener('focus', reveal);
      window.visualViewport?.removeEventListener('resize', reveal);
      cancelAnimationFrame(frame);
    };
  }, []);
  return <Stack spacing={1.5} sx={{ p: { xs: 1.5, sm: 2 }, height: '100%' }}>
    <Stack direction="row" alignItems="center" gap={1} flexWrap="wrap">
      <Button variant="text" data-navigation aria-label={text('返回会话列表', 'Back to conversations')}
        onClick={onBack} startIcon={<Contact />} sx={{display:{md:'none'},mr:'auto'}}>
        {text('会话列表','Chats')}
      </Button>
      <Typography component="h2" variant="subtitle1" sx={{ flexGrow: 1, display:{xs:standalone ? 'none' : 'block',md:'block'} }}>{text('康复助手', 'Rehabilitation assistant')}</Typography>
      <PatientDoctorHandoff compact />
    </Stack>
    <Stack ref={history} spacing={1.5} sx={{
      minHeight: 110, flex: '1 0 110px', overflowY: 'auto',
      '@container workspace (max-width: 22rem)': empty
        ? { minHeight: 0, flex: '1 0 auto', overflowY: 'visible' }
        : { maxHeight: 'max(16rem, 55dvh)' },
    }}>
      {busy && <Typography role="status">{text('正在处理…', 'Working…')}</Typography>}
      {!loaded && !busy && <Button onClick={() => void request('read')}>{text('重新读取对话', 'Reload conversation')}</Button>}
      {before && <Button disabled={busy} onClick={() => void request('older')}>{text('查看更早对话', 'Load older messages')}</Button>}
      {empty && <Stack spacing={1.5} sx={{maxWidth:'36rem', py:1}}>
        <Typography component="h3" variant="subtitle1" fontWeight={700}>{text('有什么想了解的？', 'What would you like to know?')}</Typography>
        <Typography color="text.secondary">{text('对话不会自动转发给医护。回答仅供参考，具体安排请向医护确认。', 'This chat isn’t automatically forwarded to your care team. Responses are for reference. Confirm your plan with your care team.')}</Typography>
        {!attach && !input && <Stack direction="row" flexWrap="wrap" useFlexGap gap={1}>
          {[text('训练前有哪些问题需要向医护确认？', 'What should I ask my care team before training?'),
            text('如何整理下次随访想问的问题？', 'How can I prepare questions for my next follow-up?')].map(question =>
            <Button key={question} variant="outlined" sx={{textAlign:'left'}} onClick={() => {
              setInput(question);
              inputRef.current?.focus();
            }}>{question}</Button>)}
        </Stack>}
      </Stack>}
      {messages.map(m => <Paper elevation={0} key={m.id} sx={{
        ...messageBubble(m.role === 'user'), alignSelf: m.role === 'user' ? 'end' : 'start',
        maxWidth: { xs: '92%', sm: '80%' },
      }}>
        <Typography variant="caption" color={m.role === 'user' ? 'primary' : 'text.secondary'} fontWeight={500}>{m.role === 'user' ? text('我','Me') : text('康复助手','Assistant')}</Typography>
        <Typography component="div" sx={{
          whiteSpace: 'pre-wrap', overflowWrap: 'anywhere',
          '& p, & ol, & ul': { my: 0 }, '& ul, & ol': { pl: 2.5 },
        }}>
          {m.role === 'user' ? m.content : (
            <ReactMarkdown allowedElements={['p', 'strong', 'em', 'br', 'ul', 'ol', 'li', 'code']} unwrapDisallowed>
              {m.content}
            </ReactMarkdown>
          )}
        </Typography>
      </Paper>)}
    </Stack>
    {attach && <Typography variant="body2">{text('仅引用方案日期、项目类别与日程，不含完整病历。', 'Only plan dates, categories and schedules are shared, not the full medical record.')}</Typography>}
    {error && <Alert severity="error">{error}</Alert>}
    {attach && <Button disabled={busy} onClick={() => setAttach(false)}>{text('已引用当前发布方案 · 移除', 'Published plan attached · Remove')}</Button>}
    {attach && loaded && !busy && !input && <Stack spacing={1}>
      <Stack direction="row" flexWrap="wrap" useFlexGap gap={1}>
        {[text('帮我梳理已发布的安排，标出没有说明的时间。','Summarize the published schedule and flag unspecified times.'),
          text('下次随访时，有哪些安排需要向医护确认？','Which arrangements should I confirm with my care team?')].map(question =>
          <Button key={question} variant="outlined" sx={{textAlign:'left'}} onClick={() => {
            setInput(question);
            inputRef.current?.focus();
          }}>{question}</Button>)}
      </Stack>
    </Stack>}
    <Typography variant="body2" color="text.secondary">{text('模型服务会处理本次提问和相关对话。请勿输入姓名、证件号或联系方式。', 'The model processes your question and related conversation. Please omit names, ID numbers and contact details.')}</Typography>
    <Stack direction="row" gap={1} alignItems="flex-end" flexWrap="wrap">
      <VoiceInput compact value={input} disabled={!loaded || busy} limit={1200} onChange={setInput} />
      <TextField inputRef={inputRef} multiline minRows={1} sx={{flex:'1 1 7rem',minWidth:0}} maxRows={5} value={input} disabled={!loaded || busy}
        inputProps={{maxLength:1200}} label={text('向康复助手提问','Ask the rehabilitation assistant')}
        onChange={e => setInput(e.target.value)} />
      <Button variant="contained" sx={{ minHeight: 56, borderRadius: 'var(--radius-control)', ml: 'auto' }} disabled={!loaded || busy || !input.trim()} onClick={() => void request('send')}>
        {text('发送','Send')}</Button>
    </Stack>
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
