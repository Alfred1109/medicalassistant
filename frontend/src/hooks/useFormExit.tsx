import { useEffect, useRef, useState } from 'react';
import { useBlocker } from 'react-router-dom';
import { Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle } from '@mui/material';
import { useInterface } from '../interface/InterfaceProvider';

export const formDialogSx = {
  '& .MuiDialog-paper': {
    m: { xs: 1.5, sm: 4 },
    width: { xs: 'calc(100% - 24px)', sm: 'calc(100% - 64px)' },
    maxHeight: { xs: 'calc(100% - 24px)', sm: 'calc(100% - 64px)' },
    borderRadius: 2.5,
    overflowWrap: 'anywhere',
  },
  '& .MuiDialogTitle-root': { px: 3, py: 2, fontWeight: 700, fontSize: '1.1rem' },
  '& .MuiDialogContent-root': { px: 3, py: 2.25 },
  '& .MuiDialogActions-root': { px: 3, py: 1.75, flexWrap: 'wrap', gap: 1, borderTop: 1, borderColor: 'divider' },
};

// Hold only the exit intent; form values stay in their owning dialog.
export function useFormExit(dirty: boolean, busy: boolean, close: () => void) {
  const { text } = useInterface();
  const [pending, setPending] = useState<(() => void) | null>(null);
  const committed = useRef(false);
  const blocker = useBlocker(() => !committed.current && (dirty || busy));
  useEffect(() => {
    if (busy && blocker.state === 'blocked') blocker.reset();
  }, [busy, blocker]);
  useEffect(() => {
    if (!dirty && !busy) return;
    const prevent = (event: BeforeUnloadEvent) => {
      if (committed.current) return;
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener('beforeunload', prevent);
    return () => window.removeEventListener('beforeunload', prevent);
  }, [dirty, busy]);

  const stay = () => {
    setPending(null);
    if (blocker.state === 'blocked') blocker.reset();
  };
  const leave = () => {
    if (busy) return;
    setPending(null);
    if (blocker.state === 'blocked') {
      committed.current = true;
      blocker.proceed();
      close();
    } else {
      pending?.();
    }
  };
  const requestChange = (action: () => void, needsPrompt = dirty) => {
    if (busy) return;
    if (needsPrompt) setPending(() => action);
    else action();
  };
  return {
    requestChange,
    requestClose: () => requestChange(close),
    markSaved: () => { committed.current = true; },
    prompt: <Dialog open={!busy && (!!pending || blocker.state === 'blocked')} onClose={stay}
      fullWidth maxWidth="xs" sx={formDialogSx}>
      <DialogTitle>{text('放弃本次填写？', 'Discard changes?')}</DialogTitle>
      <DialogContent dividers>
        <Alert severity="warning">{text('尚未提交的内容和选择将丢失。', 'Unsaved entries and selections will be lost.')}</Alert>
      </DialogContent>
      <DialogActions>
        <Button color="error" onClick={leave}>{text('放弃填写', 'Discard')}</Button>
        <Button autoFocus variant="contained" onClick={stay}>{text('继续填写', 'Keep editing')}</Button>
      </DialogActions>
    </Dialog>,
  };
}
