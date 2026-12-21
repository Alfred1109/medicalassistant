import React, { useEffect, useRef, useState } from 'react';
import { Alert, Button, Paper, Stack, TextField, Typography } from '@mui/material';
import { useInterface } from '../../interface/InterfaceProvider';
import { useFormExit } from '../../hooks/useFormExit';
import { useDecision } from '../../hooks/useDecision';
import http from '../../services/httpClient';
import MarkdownRenderer from '../Common/MarkdownRenderer';

type Turn = { id: string; question: string; answer: string };

export default function ClinicalConversation({ id }: { id: string }) {
  const { text } = useInterface();
  const [turns, setTurns] = useState<Turn[]>([]);
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const active = useRef<AbortController | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const latest = useRef<HTMLDivElement>(null);
  const exit = useFormExit(!!query.trim(), busy, () => {});
  const reset = useDecision(id);
  useEffect(() => () => active.current?.abort(), []);
  useEffect(() => {
    if (turns.length) latest.current?.scrollIntoView({ block: 'nearest' });
  }, [turns]);

  async function send(event: React.FormEvent) {
    event.preventDefault();
    const question = query.trim();
    if (!question || active.current) return;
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
      setFailure(code === 'LLM_NOT_CONFIGURED' ? text('模型尚未配置，请联系管理员。','Contact an administrator to configure the model.')
        : error.response?.status === 409 ? text('对话依据已变更，请刷新助手后重新提问。','Reload this assistant before continuing.')
        : text('未确认回复，问题已保留。请求可能已处理，不会自动重发。','Reply unconfirmed. Your question is preserved and will not be resent automatically.'));
    } finally {
      active.current = null;
      if (!request.signal.aborted) setBusy(false);
    }
  }

  return <Stack spacing={2} sx={{ overflowWrap: 'anywhere' }}>
    {exit.prompt}{reset.prompt}
    <Stack direction="row" justifyContent="space-between" alignItems="center">
      <Typography variant="h6">{text('与助手对话','Conversation')}</Typography>
      {!!turns.length && <Button disabled={busy} onClick={async () => {
        if (await reset.ask('discard', text('结束当前对话并清空输入？已保存的问答记录不会删除。','End this conversation and clear the input? Saved records remain.'))) {
          setTurns([]); setFailure(''); setQuery(''); input.current?.focus();
        }
      }}>{text('新对话','New chat')}</Button>}
    </Stack>
    <Typography variant="body2" color="text.secondary">{text(
      '输入及最近 4 轮对话可能由外部模型处理。请勿输入可识别患者的信息。问答会保存，离开后不接续，换患者请开新对话。',
      'An external model may process your input and up to four prior turns. Exchanges are recorded; leaving ends this session. Omit identifiers and start fresh for each patient.')}</Typography>
    <Stack role="log" spacing={2}>
      {turns.map((turn, i) => <Stack spacing={1} key={turn.id}>
        <Paper variant="outlined" sx={{ p: 2, alignSelf: 'end', maxWidth: '92%', bgcolor: 'action.hover', whiteSpace: 'pre-wrap' }}>{turn.question}</Paper>
        <div ref={i === turns.length - 1 ? latest : null}>
          <Typography variant="caption" color="primary">{text('AI 草稿 · 非诊疗意见，请核对原始记录','AI draft · not medical advice; verify records')}</Typography>
          <MarkdownRenderer textOnlyLinks content={turn.answer} />
        </div>
      </Stack>)}
    </Stack>
    {failure && <Alert severity="warning">{failure}</Alert>}
    <Stack component="form" onSubmit={send} spacing={1}>
      <TextField multiline minRows={2} maxRows={8} inputRef={input} inputProps={{ maxLength: 6000 }}
        label={turns.length ? text('继续追问','Follow up') : text('输入问题或脱敏记录','Question or de-identified notes')}
        value={query} disabled={busy} onChange={e => setQuery(e.target.value)} />
      <Button sx={{ alignSelf: 'end' }} type="submit" variant="contained" disabled={busy || !query.trim()}>
        {busy ? text('正在生成…','Generating…') : text('发送','Send')}
      </Button>
    </Stack>
  </Stack>;
}
