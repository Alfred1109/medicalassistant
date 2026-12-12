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
    <Alert severity="info" sx={{ my: 2 }}>{text('这里只显示已经保存的模板。模板由医生或管理员编写，页面不会预置法律文本。', 'Only saved templates appear here. Doctors or administrators create templates; this page does not supply legal text.')}</Alert>
    {error && <Alert severity="error">{error}</Alert>}
    {rows.length === 0 && !error && <Typography color="text.secondary">{text('还没有模板。', 'There are no templates yet.')}</Typography>}
    {rows.map(row => <Typography key={row.id}>{row.title}</Typography>)}
  </Box>;
};

export default ConsentTemplateList;
