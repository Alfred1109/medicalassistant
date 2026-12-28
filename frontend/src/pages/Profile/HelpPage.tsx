import WorkspaceHeading from '../../components/common/WorkspaceHeading';
import { useState } from 'react';
import { Box, Button, Container, Paper, TextField, Typography } from '@mui/material';
import { ArrowBackOutlined } from '@mui/icons-material';
import { useInterface } from '../../interface/InterfaceProvider';
import { helpTopics } from './helpTopics';

export default function HelpPage({ onBack }: { onBack?: () => void }) {
  const { text, label } = useInterface();
  const [query, setQuery] = useState('');
  const term = query.trim().toLowerCase();
  const matches = (value: string) => value.toLowerCase().includes(term);
  const topics = helpTopics(text).map(({ title, entries }) => ({
    title, entries: matches(title) ? entries : entries.filter(matches),
  })).filter(topic => topic.entries.length);

  return <Container maxWidth="sm" disableGutters sx={{ pb: 4 }}>
    {onBack && <>
      <Button startIcon={<ArrowBackOutlined />} onClick={onBack}>{label('我的')}</Button>
      <WorkspaceHeading title={text('使用帮助', 'Help')} />
    </>}
    <TextField fullWidth type="search" label={text('搜索帮助', 'Search help')} value={query}
      onChange={event => setQuery(event.target.value)} sx={{ mb: 2 }} />
    {!topics.length && <Typography role="status">{text('没有匹配的帮助内容', 'No results')}</Typography>}
    <Paper sx={{ '& details + details': { borderTop: 1, borderColor: 'divider' } }}>
      {topics.map(({ title, entries }) => <Box component="details" key={title + term} open={!!term} sx={{ px: 2 }}>
        <Box component="summary" sx={{ py: 1.75, cursor: 'pointer', fontWeight: 600 }}>{title}</Box>
        <Box component="ul" sx={{ m: 0, pl: 2.5, pb: 2, color: 'text.secondary', overflowWrap: 'anywhere' }}>
          {entries.map(entry => <Typography component="li" key={entry} sx={{ mb: 1 }}>{entry}</Typography>)}
        </Box>
      </Box>)}
    </Paper>
  </Container>;
}
