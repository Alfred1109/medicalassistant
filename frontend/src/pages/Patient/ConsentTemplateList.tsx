import WorkspaceHeading from '../../components/common/WorkspaceHeading';
import React, { useEffect, useState } from 'react';
import { Alert, Box, Typography } from '@mui/material';
import httpClient from '../../services/httpClient';
import { useInterface } from '../../interface/InterfaceProvider';

const ConsentTemplateList: React.FC = () => {
  const { text } = useInterface();
  const [rows, setRows] = useState<Array<{ id: string; title: string }>>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let active = true;
    setLoading(true);
    httpClient.get('/consent/templates').then(({ data }) => { if (active) setRows(data.templates || []); })
      .catch(() => { if (active) setError(text('模板没有加载出来。', 'Templates could not be loaded.')); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [text]);
  return <Box>
    <WorkspaceHeading title={text('知情同意模板', 'Consent templates')} />
    {error && <Alert severity="error">{error}</Alert>}
    {loading && <Typography role="status">{text('正在读取模板…', 'Loading templates…')}</Typography>}
    {rows.length === 0 && !error && !loading && <Box><Typography color="text.secondary">{text('还没有模板。', 'There are no templates yet.')}</Typography>
      <Typography color="text.secondary">{text('可在此查看可用的知情同意模板。', 'Available consent templates appear here.')}</Typography></Box>}
    {rows.map(row => <Typography key={row.id}>{row.title}</Typography>)}
  </Box>;
};

export default ConsentTemplateList;
