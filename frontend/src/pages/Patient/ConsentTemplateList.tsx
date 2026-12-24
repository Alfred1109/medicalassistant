import React, { useEffect, useState } from 'react';
import { Alert, Box, Typography } from '@mui/material';
import httpClient from '../../services/httpClient';
import { useInterface } from '../../interface/InterfaceProvider';

const ConsentTemplateList: React.FC = () => {
  const { text } = useInterface();
  const [rows, setRows] = useState<Array<{ id: string; title: string }>>([]);
  const [error, setError] = useState('');
  useEffect(() => {
    httpClient.get('/consent/templates').then(({ data }) => setRows(data.templates || [])).catch(() => setError(text('模板没有加载出来。', 'Templates could not be loaded.')));
  }, [text]);
  return <Box>
    <Typography component="h1" variant="h5" gutterBottom>{text('知情同意模板', 'Consent templates')}</Typography>
    {error && <Alert severity="error">{error}</Alert>}
    {rows.length === 0 && !error && <Typography color="text.secondary">{text('还没有模板。', 'There are no templates yet.')}</Typography>}
    {rows.map(row => <Typography key={row.id}>{row.title}</Typography>)}
  </Box>;
};

export default ConsentTemplateList;
