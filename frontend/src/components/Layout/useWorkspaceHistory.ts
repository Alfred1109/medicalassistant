import { createContext, useContext, useLayoutEffect, useMemo, type MouseEvent } from 'react';
import { useLocation, useNavigate, useNavigationType } from 'react-router-dom';

type Visit = {
  key: string;
  path: string;
  toolSearch?: string;
  expandedToolsFor?: string;
  patientList?: { keyword:string; page:number; patientId?:string };
  bodyPart?: string;
  difficulty?: string;
  exerciseType?: string;
  videoOnly?: boolean;
  latestFirst?: boolean;
  // Keep the exercise context off URLs and out of persistent browser history.
  exerciseReturn?: { anchor: string; question?: { conversationId: string; name: string } };
  shortcut?: { href: string; top: number; index: number; tile: boolean };
};

// A loading queue's "view all", a tab and a dashboard tile can share a URL.
// Ignore links added outside the tile grid when finding the original icon.
function matchingLinks(href: string, tile: boolean) {
  const selector = tile ? 'main a[data-tool-tile]' : 'main a[href]:not([data-tool-tile])';
  return Array.from(document.querySelectorAll<HTMLAnchorElement>(selector)).filter(link => link.href === href);
}

function restoreShortcut(shortcut: NonNullable<Visit['shortcut']>) {
  const main = document.querySelector('main');
  if (!main) return;
  // A task link may not exist until the dashboard's request completes.
  // Never pull focus back if the user has already moved on.
  const initialFocus = document.activeElement;
  const controller = new AbortController();
  let resizes: ResizeObserver | undefined;
  const stop = () => {
    controller.abort();
    additions.disconnect();
    resizes?.disconnect();
    cancelAnimationFrame(frame);
    clearTimeout(timeout);
  };
  const restore = () => {
    if (document.activeElement !== initialFocus && document.activeElement !== document.body) return stop();
    const target = matchingLinks(shortcut.href, shortcut.tile)[shortcut.index];
    if (!target) {
      additions.observe(main, { childList: true, subtree: true });
      return;
    }
    additions.disconnect();
    target.focus({ preventScroll: true });
    const align = () => {
      // Native scroll anchoring can change scrollY as tasks arrive. Only
      // actual user input (below) or a focus change cancels the adjustment.
      if (document.activeElement !== target) return stop();
      const top = document.querySelector('header.MuiAppBar-root')?.getBoundingClientRect().bottom ?? 0;
      const bottom = document.querySelector('[data-role-dock]')?.getBoundingClientRect().top ?? innerHeight;
      const rect = target.getBoundingClientRect();
      const visibleTop = Math.max(top + 8, Math.min(shortcut.top, bottom - rect.height - 8));
      window.scrollBy(0, rect.top - visibleTop);
    };
    // Pending-task counts can also add a row above an existing tile.
    resizes = new ResizeObserver(align);
    resizes.observe(target.closest('nav') ?? main);
    align();
  };
  const additions = new MutationObserver(restore);
  const frame = requestAnimationFrame(restore);
  const timeout = window.setTimeout(stop, 5000);
  for (const event of ['pointerdown', 'keydown', 'wheel']) {
    window.addEventListener(event, stop, { signal: controller.signal, passive: true, capture: true });
  }
  return stop;
}

// Only committed entries in this signed-in layout are eligible for Back. The
// router owns the actual URL, patient context, draft blockers and forward stack.
export function useWorkspaceHistory(actor: string, launcher: boolean) {
  const location = useLocation();
  const action = useNavigationType();
  const navigate = useNavigate();
  const { visits } = useMemo(() => ({ actor, visits: new Map<number, Visit>() }), [actor]);
  const { current, index } = useMemo(() => {
    // A blocked browser Back may temporarily move the native index without
    // changing the router location. Read the two together on navigation only.
    const index: number = window.history.state?.idx ?? 0;
    const path = location.pathname + location.search + location.hash;
    const saved = visits.get(index);
    const current: Visit = saved?.key === location.key ? saved : { key: location.key, path };
    return { current, index };
  }, [visits, location]);
  const previous = visits.get(index - 1);

  useLayoutEffect(() => {
    // A push after Back discards the forward branch. A replace stays at the
    // same depth, even when a filter or a redirect gives the entry a new key.
    for (const i of visits.keys()) {
      if ((action === 'PUSH' && i > index) || Math.abs(i - index) > 64) visits.delete(i);
    }
    visits.set(index, current);
    if (action !== 'POP') {
      if (action === 'PUSH' && !location.hash && (launcher || previous?.shortcut)) window.scrollTo(0, 0);
      return;
    }
    if (current.shortcut) return restoreShortcut(current.shortcut);
  }, [action, current, index, launcher, location.hash, previous, visits]);

  const rememberShortcut = (event: MouseEvent<HTMLElement>) => {
    if (!launcher || event.button || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    const link = event.target instanceof Element && event.target.closest<HTMLAnchorElement>('a[href]');
    if (!link || !event.currentTarget.contains(link) || link.target === '_blank') return;
    const tile = link.hasAttribute('data-tool-tile');
    current.shortcut = {
      href: link.href, top: link.getBoundingClientRect().top, tile,
      index: matchingLinks(link.href, tile).indexOf(link),
    };
  };

  const back = (fallback: string) => {
    if (previous) navigate(-1);
    else navigate(fallback, { replace: true });
  };
  return { current, previous, rememberShortcut, back };
}

export const WorkspaceHistory = createContext<ReturnType<typeof useWorkspaceHistory> | null>(null);

export function usePageBack() {
  const history = useContext(WorkspaceHistory);
  const navigate = useNavigate();
  // A button that explicitly names a destination must not pop to a different
  // page. Reuse the entry (and filters) when that destination is the caller.
  const returnTo = (destination: string) => {
    const caller = history?.previous?.path;
    // An explicit queue must match; a bare list path may keep its filters.
    if (history && (caller === destination || caller?.split(/[?#]/)[0] === destination)) history.back(destination);
    else navigate(destination, { replace: true });
  };
  return { back: history?.back ?? returnTo, returnTo };
}
