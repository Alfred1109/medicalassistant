import { createContext, useCallback, useContext, useLayoutEffect, useRef, type ReactNode } from 'react';

type RequestExit = (action: () => void) => void;
const DraftExitContext = createContext<{
  requestExit: RequestExit;
  register: (request: RequestExit) => () => void;
} | null>(null);

export function DraftExitProvider({ children }: { children: ReactNode }) {
  const latest = useRef<RequestExit | null>(null);
  const register = useCallback((request: RequestExit) => {
    latest.current = request;
    return () => { if (latest.current === request) latest.current = null; };
  }, []);
  const requestExit = useCallback<RequestExit>((action) => {
    if (latest.current) latest.current(action);
    else action();
  }, []);
  return <DraftExitContext.Provider value={{ requestExit, register }}>{children}</DraftExitContext.Provider>;
}

export function useDraftExitRequest() {
  return useContext(DraftExitContext)?.requestExit;
}

export function useDraftExitGuard(active: boolean, request: RequestExit) {
  const register = useContext(DraftExitContext)?.register;
  useLayoutEffect(() => {
    if (active && register) return register(request);
  }, [active, register, request]);
}
