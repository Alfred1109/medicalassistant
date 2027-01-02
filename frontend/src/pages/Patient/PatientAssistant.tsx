import VoiceInput from '../../components/common/VoiceInput';
import ReactMarkdown from 'react-markdown';
import { messageBubble } from '../../components/common/messageBubble';
import { useEffect, useRef, useState } from 'react';
import { Alert, Button, Chip, CircularProgress, Paper, Stack, TextField, Typography } from '@mui/material';
import { Contact } from '../../components/common/LineIcons';
import { Link as RouterLink, useLocation, useMatch, useSearchParams } from 'react-router-dom';
import { useSelector } from 'react-redux';
import type { RootState } from '../../store';
import httpClient from '../../services/httpClient';
import { useInterface } from '../../interface/InterfaceProvider';
import PatientDoctorHandoff from '../../components/Communication/PatientDoctorHandoff';

const QUICK_ACTION_RULES = [
  { pattern: /方案|训练|计划|动作/, labelZh: '查看我的方案', labelEn: 'View plans', to: '/app/rehab-plans' },
  { pattern: /医护|医生|治疗师|健康管理师|联系/, labelZh: '联系医护', labelEn: 'Contact care team', to: '/app/patient/doctor-contact' },
  { pattern: /随访|复诊/, labelZh: '我的随访', labelEn: 'My follow-ups', to: '/app/patient/follow-ups' },
  { pattern: /日常记录|饮食|症状|打卡/, labelZh: '日常记录', labelEn: 'Daily records', to: '/app/patient/daily-records' },
];

function quickActionsFor(content: string) {
  return QUICK_ACTION_RULES.filter(rule => rule.pattern.test(content)).slice(0, 3);
}

const path = '/patient-assistant/conversation';
interface MessageAction { label: string; to: string }
interface Message { id: string; role: 'user' | 'assistant'; content: string; plan_version_id?: string; actions?: MessageAction[] }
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
          whiteSpace: m.role === 'user' ? 'pre-wrap' : 'normal',
          overflowWrap: 'anywhere',
          lineHeight: 1.65,
          fontSize: '0.95rem',
          '& p': { my: 0.75 },
          '& p:first-of-type': { mt: 0.25 },
          '& p:last-of-type': { mb: 0 },
          '& h3, & h4': { fontSize: '0.95rem', fontWeight: 700, mt: 1.25, mb: 0.5 },
          '& ul, & ol': { my: 0.5, pl: 2.25 },
          '& li': { my: 0.25, lineHeight: 1.6 },
          '& strong': { fontWeight: 700 },
          '& code': { px: 0.5, py: 0.125, borderRadius: 0.75, bgcolor: 'action.hover', fontSize: '0.88em' },
        }}>
          {m.role === 'user' ? m.content : (
            <ReactMarkdown allowedElements={['p', 'strong', 'em', 'br', 'ul', 'ol', 'li', 'code', 'h3', 'h4']} unwrapDisallowed>
              {m.content}
            </ReactMarkdown>
          )}
        </Typography>
        {m.role === 'assistant' && (() => {
          const actions = m.actions?.length
            ? m.actions.filter(a => a?.to?.startsWith('/app/')).map(a => ({ label: a.label, to: a.to }))
            : quickActionsFor(m.content).map(a => ({ label: text(a.labelZh, a.labelEn), to: a.to }));
          if (!actions.length) return null;
          return (
            <Stack direction="row" spacing={0.75} flexWrap="wrap" useFlexGap sx={{ mt: 1.25, pt: 1, borderTop: 1, borderColor: 'divider' }}>
              {actions.map(action => (
                <Chip
                  key={action.to}
                  component={RouterLink}
                  to={action.to}
                  clickable
                  size="small"
                  variant="outlined"
                  color="primary"
                  label={action.label}
                  sx={{ textDecoration: 'none', height: 28 }}
                />
              ))}
            </Stack>
          );
        })()}
      </Paper>)}
      {busy && (
        <Paper elevation={0} role="status" sx={{ ...messageBubble(false), alignSelf: 'start', py: 1.25, px: 1.75 }}>
          <Stack direction="row" spacing={1} alignItems="center">
            <CircularProgress size={14} />
            <Typography variant="body2" color="text.secondary">
              {text('正在查看你的方案与记录…', 'Checking your plan and records…')}
            </Typography>
          </Stack>
        </Paper>
      )}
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
