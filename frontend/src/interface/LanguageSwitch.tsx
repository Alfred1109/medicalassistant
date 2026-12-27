import { useState, type ReactNode } from 'react';
import { Alert, Button, Snackbar } from '@mui/material';
import { useInterface } from './InterfaceProvider';

export default function LanguageSwitch({ startIcon }: { startIcon?: ReactNode }) {
  const { preferences, ready, saving, save, text } = useInterface();
  const [failed, setFailed] = useState(false);
  const target = preferences.language === 'en-US' ? 'zh-CN' : 'en-US';
  return <>
    <Button startIcon={startIcon} variant={startIcon ? 'text' : 'outlined'} sx={{ '@container (max-width: 19rem)': {
      minWidth:44, minHeight:44, '& span[lang]':{display:'none'},
      '&::after':{content:target==='en-US'?'"EN"':'"中"'},
    } }} size="small" color="inherit" disabled={!ready || saving}
      aria-label={text('切换至英文', 'Switch to Chinese')}
      onClick={() => { setFailed(false); void save({ language: target }).catch(() => setFailed(true)); }}>
      <span lang={target}>{target === 'en-US' ? 'English' : '简体中文'}</span>
    </Button>
    <Snackbar open={failed} autoHideDuration={4500} onClose={() => setFailed(false)}>
      <Alert severity="error" onClose={() => setFailed(false)}>
        {text('语言切换未保存，请重试。', 'Could not save the language preference. Try again.')}
      </Alert>
    </Snackbar>
  </>;
}
