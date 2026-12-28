import { messageBubble } from '../common/messageBubble';
import AutoAwesomeOutlined from '@mui/icons-material/AutoAwesomeOutlined';
import React, { useEffect, useRef, useState } from 'react';
import { Alert, Button, Paper, Stack, TextField, Typography } from '@mui/material';
import { useInterface } from '../../interface/InterfaceProvider';
import { useFormExit } from '../../hooks/useFormExit';
import { useDecision } from '../../hooks/useDecision';
import http from '../../services/httpClient';
import MarkdownRenderer from '../Common/MarkdownRenderer';

type Turn = { id: string; question: string; answer: string };

export default function ClinicalConversation({ id, task }: { id: string; task?: string }) {
  const { text } = useInterface();
  const [turns, setTurns] = useState<Turn[]>([]);
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [expired, setExpired] = useState(false);
  const [failure, setFailure] = useState('');
  const active = useRef<AbortController | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const latest = useRef<HTMLDivElement>(null);
  const exit = useFormExit(!!query.trim(), busy, () => {});
  const reset = useDecision(id);
  useEffect(() => () => active.current?.abort(), []);
  useEffect(() => {
    const pane = log.current;
    const reply = latest.current;
    if (!pane || !reply) return;
    // Reflow the latest reply with the viewport, unless the reader scrolled away.
    let alignedTop = pane.scrollTop;
    let previousEnd = 0;
    const alignReply = () => {
      // Compare against the previous layout: scroll events can arrive after resize.
      const following = Math.abs(pane.scrollTop - alignedTop) <= 1 ||
        Math.abs(pane.scrollTop - previousEnd) <= 1;
      previousEnd = pane.scrollHeight - pane.clientHeight;
      alignedTop = Math.min(previousEnd,
        pane.scrollTop + reply.getBoundingClientRect().top - pane.getBoundingClientRect().top);
      if (following) pane.scrollTop = alignedTop;
    };
    alignReply();
    const observer = new ResizeObserver(alignReply);
    observer.observe(pane);
    return () => observer.disconnect();
  }, [turns]);

  const starter = id === 'builtin-followup'
    ? text('请从以下脱敏记录中整理随访要点，区分已确认事项和待追问问题：', 'Summarize confirmed facts and follow-up questions from these de-identified notes: ')
    : id === 'builtin-training'
      ? text('请整理以下训练记录，区分完成情况、困难和待核实事项：', 'Summarize progress, difficulties and open questions from this training log: ')
      : text('请整理以下脱敏记录，区分事实和待核实事项：', 'Separate facts and open questions from these de-identified notes: ');
  const starters = [
    [text('整理记录', 'Summarize notes'), starter],
    [text('查找缺失信息', 'Find missing details'), text('请列出以下记录缺失的信息和需要确认的问题，不要推测：', 'List missing details and questions to confirm without guessing: ')],
  ];

  async function send(event: React.FormEvent) {
    event.preventDefault();
    const question = query.trim();
    if (!question || expired || active.current) return;
    const request = new AbortController();
    active.current = request;
    setBusy(true);
    setFailure('');
    try {
      const { data } = await http.post('/agents/' + id + '/query', {
        query: question, previous_id: turns[turns.length - 1]?.id,
      }, { signal: request.signal, timeout: 90000 });
      if (request.signal.aborted) return;
      const token = data?.metadata?.turn_id;
      if (data?.metadata?.agent_id !== id || !/^[a-f0-9]{24}$/.test(token) ||
          typeof data.response !== 'string' || !data.response.trim()) throw Error();
      setTurns([...turns, { id: token, question, answer: data.response }]);
      setQuery('');
    } catch (error: any) {
      if (request.signal.aborted) return;
      const code = error.response?.data?.error;
      if (error.response?.status === 409 && turns.length && code === 'AGENT_CONTEXT_CHANGED') {
        setExpired(true);
        return;
      }
      setFailure(code === 'LLM_NOT_CONFIGURED' ? text('模型尚未配置，请联系管理员。','Contact an administrator to configure the model.')
        : error.response?.status === 409 ? text('对话依据已变更，请刷新助手后重新提问。','Reload this assistant before continuing.')
        : text('未确认回复，问题已保留。请求可能已处理，不会自动重发。','Reply unconfirmed. Your question is preserved and will not be resent automatically.'));
    } finally {
      active.current = null;
      if (!request.signal.aborted) setBusy(false);
    }
  }

  return <Stack spacing={1.5} sx={{ maxWidth: 780, mx: 'auto', overflowWrap: 'anywhere' }}>
    {exit.prompt}{reset.prompt}
    <Stack direction="row" justifyContent="space-between" alignItems="center">
      <Typography component="h2" variant="h6" sx={{ display: "flex", alignItems: "center", gap: 1 }}><AutoAwesomeOutlined color="primary" />{turns.length ? text(`已对话 ${turns.length} 轮`, `Turns: ${turns.length}`) : text('开始对话','Start a conversation')}</Typography>
      {!!turns.length && <Button disabled={busy} onClick={async () => {
        if (await reset.ask('discard', text('结束当前对话并清空输入？已保存的问答记录不会删除。','End this conversation and clear the input? Saved records remain.'))) {
          setTurns([]); setExpired(false); setFailure(''); setQuery(''); input.current?.focus();
        }
      }}>{text('新对话','New chat')}</Button>}
    </Stack>
    <Typography variant="body2" color="text.secondary" sx={{ lineHeight: 1.6, bgcolor: "action.hover", px: 1.5, py: 1, borderRadius: "var(--radius-control)" }}>{text(
      '输入及最近 4 轮对话可能由外部模型处理。请勿输入可识别患者的信息。问答会保存，离开后不接续，换患者请开新对话。',
      'An external model may process your input and up to four prior turns. Exchanges are recorded; leaving ends this session. Omit identifiers and start fresh for each patient.')}</Typography>
    {!turns.length && task && <Typography variant="body2">{task}</Typography>}
    {!turns.length && <Stack direction="row" flexWrap="wrap" gap={1}>
      {starters.map(([label, prompt]) => <Button key={label} variant="outlined" disabled={busy || !!query}
        sx={{ minHeight: 44 }} onClick={() => { setQuery(prompt); input.current?.focus(); }}>
        {label}
      </Button>)}
    </Stack>}
    <Stack ref={log} role="log" aria-label={text('对话记录','Conversation history')} tabIndex={turns.length ? 0 : -1}
      spacing={2} sx={{
        '--chat-chrome': '25rem',
        '@container workspace (max-width: 20rem)': { '--chat-chrome': '29rem' },
        maxHeight: 'clamp(10rem, calc(100dvh - var(--top-bar, 64px) - var(--bottom-bar, 0px) - var(--chat-chrome)), 40rem)',
        overflowY: 'auto', overflowAnchor: 'none',
        '&& :is(h1,h2,h3,h4,h5,h6)': { typography: 'subtitle1', fontWeight: 700, mt: 1.5, mb: 0.5 },
        '&& :is(p,li)': { lineHeight: 1.75 }, '&& pre': { whiteSpace: 'pre-wrap' }, pr: 0.5, '& > *': { flexShrink: 0 },
        '&:focus-visible': { outline: '2px solid', outlineColor: 'primary.main' } }}>
      {turns.map((turn, i) => <Stack spacing={1.5} key={turn.id}>
        <Paper elevation={0} sx={{ ...messageBubble(true), alignSelf: 'end', maxWidth: { xs: '90%', sm: '80%' }, whiteSpace: 'pre-wrap' }}>{turn.question}</Paper>
        <div ref={i === turns.length - 1 ? latest : null}>
          <Typography variant="caption" color="text.secondary" sx={{ display: "flex", gap: 0.75, alignItems: "center", mb: 0.5 }}><AutoAwesomeOutlined color="primary" fontSize="small" />{text('AI 草稿 · 非诊疗意见，请核对原始记录','AI draft · not medical advice; verify records')}</Typography>
          <MarkdownRenderer textOnlyLinks content={turn.answer} />
        </div>
      </Stack>)}
    </Stack>
    {expired && <Alert severity="warning">
      {text('原对话依据已变更，不能继续追问。请核对上方记录，新对话不会带入历史内容。', 'Context changed. Review the messages above. A new chat will not include previous turns.')}
      <Button sx={{ display: 'block', minHeight: 44 }} onClick={() => {
        setTurns([]);
        setExpired(false);
        input.current?.focus();
      }}>{text('保留问题，开启新对话', 'Keep question and start a new chat')}</Button>
    </Alert>}
    {failure && <Alert severity="warning">{failure}</Alert>}
    <Stack component="form" onSubmit={send} direction="row" alignItems="center" spacing={1} sx={{ p: 1, border: 1, borderColor: "divider", borderRadius: "var(--radius-inset)", "&:focus-within": { borderColor: "primary.main" }, "& fieldset": { border: 0 } }}>
      <TextField fullWidth size="small" multiline minRows={2} maxRows={5} inputRef={input} inputProps={{ maxLength: 6000 }}
        label={expired ? text('已保留的问题','Saved question') : turns.length ? text('继续追问','Follow up') : text('输入问题或脱敏记录','Question or de-identified notes')}
        value={query} disabled={busy} onChange={e => setQuery(e.target.value)} />
      <Button sx={{ minHeight: 44, flexShrink: 0, maxWidth: "44%" }} type="submit" variant="contained" disabled={expired || busy || !query.trim()}>
        {busy ? text('正在生成…','Generating…') : text('发送','Send')}
      </Button>
    </Stack>
  </Stack>;
}
