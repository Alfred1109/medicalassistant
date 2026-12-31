import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle } from '@mui/material';
import { useInterface } from '../interface/InterfaceProvider';
import { formDialogSx } from './useFormExit';

const actions = {
  discard: ['放弃修改', 'Discard changes'], replace: ['确认替换', 'Replace'],
  sign: ['确认签认', 'Sign off'], revoke: ['确认退出', 'Sign out'],
  cancelTask: ['取消任务', 'Cancel task'], remove: ['确认删除', 'Delete'],
} as const;
type Choice = { action: keyof typeof actions; message: string };

// Each prompt belongs to its originating editor. Never resume a write after context loss.
export function useDecision(scope?: string) {
  const { text } = useInterface();
  const [choice, setChoice] = useState<Choice>();
  const pending = useRef<(accepted: boolean) => void>();
  useLayoutEffect(() => {
    setChoice(undefined);
    return () => {
      pending.current?.(false);
      pending.current = undefined;
    };
  }, [scope]);
  const ask = useCallback((action: Choice['action'], message: string) =>
    new Promise<boolean>(resolve => {
      if (pending.current) return resolve(false);
      pending.current = resolve;
      setChoice({ action, message });
    }), []);
  const finish = (accepted: boolean) => {
    pending.current?.(accepted);
    pending.current = undefined;
    setChoice(undefined);
  };
  const label = choice && actions[choice.action];
  const verb = label && text(label[0], label[1]);
  const prompt = <Dialog open={!!choice} onClose={() => finish(false)} sx={formDialogSx} fullWidth maxWidth="xs">
    <DialogTitle>{verb}</DialogTitle>
    <DialogContent dividers>
      <Alert severity={choice?.action === 'sign' ? 'info' : 'warning'}>{choice?.message}</Alert>
    </DialogContent>
    <DialogActions>
      <Button autoFocus onClick={() => finish(false)}>{text('返回','Go back')}</Button>
      <Button variant="contained" color={choice?.action === 'sign' ? 'primary' : 'error'}
        onClick={() => finish(true)}>{verb}</Button>
    </DialogActions>
  </Dialog>;
  return { ask, prompt };
}
