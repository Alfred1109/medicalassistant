import { useLayoutEffect } from 'react';
import { useSelector } from 'react-redux';
import type { RootState } from '../../store';
import type { useFormExit } from '../../hooks/useFormExit';

export function useAdminId() {
  return useSelector((state: RootState) => state.auth.user?.id);
}

// Only one route blocker per workspace. Child forms report state, never their contents.
export type PanelGuard = {
  onGuard: (state: { dirty: boolean; busy: boolean }) => void;
  requestChange: ReturnType<typeof useFormExit>['requestChange'];
};

export function usePanelGuard(onGuard: PanelGuard['onGuard'], dirty: boolean, busy: boolean) {
  useLayoutEffect(() => { onGuard({ dirty, busy }); }, [onGuard, dirty, busy]);
}
