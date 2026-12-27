import { useEffect, useRef, useState } from 'react';
import { alpha } from '@mui/material/styles';
import { Close } from '@mui/icons-material';
import { Box, Button, IconButton } from '@mui/material';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useInterface } from '../../interface/InterfaceProvider';

type WorkspacePage = { path: string; name: string };
type OpenPage = WorkspacePage & { destination: string };

export default function AdminWorkspaceTabs({ home, active }: { home: string; active?: WorkspacePage }) {
  const { label, text } = useInterface();
  const { pathname, search, hash, state } = useLocation();
  const navigate = useNavigate();
  const [pages, setPages] = useState<OpenPage[]>([]);
  const closeSequence = useRef(0);
  const pendingClose = useRef<{ id: number; path: string }>();
  const activePath = active?.path;
  const activeName = active?.name;
  const destination = pathname + search + hash;

  useEffect(() => {
    const closed = pendingClose.current?.id === state?.adminTabClose ? pendingClose.current : undefined;
    if (closed) pendingClose.current = undefined;
    setPages(current => {
      const remaining = closed ? current.filter(page => page.path !== closed.path) : current;
      if (!activePath || !activeName) return remaining;
      const opened = { path: activePath, name: activeName, destination };
      const existing = remaining.find(page => page.path === activePath);
      if (!existing) return [...remaining.slice(-7), opened];
      if (existing.destination === destination) return remaining;
      return remaining.map(page => page.path === activePath ? opened : page);
    });
  }, [activePath, activeName, destination, state]);

  const close = (path: string) => {
    if (path !== activePath) {
      setPages(current => current.filter(page => page.path !== path));
      return;
    }
    const index = pages.findIndex(page => page.path === path);
    const next = pages[index - 1] ?? pages[index + 1];
    const id = ++closeSequence.current;
    // Wait for route guards to allow the transition before removing the tab.
    pendingClose.current = { id, path };
    navigate(next?.destination ?? home, { state: { adminTabClose: id } });
  };

  if (!pages.length && !activePath) return null;

  return <Box component="nav" aria-label={text('管理工作页', 'Open administration pages')} sx={{
    display: 'flex', alignItems: 'stretch', gap: '2px', overflowX: 'auto', mb: 2, px: 0.5, pt: 0.5,
    bgcolor: theme => alpha(theme.palette.primary.main, 0.07),
    borderBottom: '1px solid', borderColor: 'divider',
  }}>
    {[{ path: home, name: '首页', destination: home }, ...pages].map(page => {
      const selected = page.path === (activePath ?? pathname);
      const name = label(page.name);
      return <Box key={page.path} sx={{
        display: 'flex', flexShrink: 0, alignItems: 'center', borderRadius: '4px 4px 0 0',
        borderTop: '2px solid', borderColor: selected ? 'primary.main' : 'transparent',
        bgcolor: selected ? 'background.paper' : 'transparent',
      }}>
        <Button component={Link} to={page.destination} size="small" aria-current={selected ? 'page' : undefined}
          color={selected ? 'primary' : 'inherit'} sx={{ whiteSpace: 'nowrap', px: 1.25, minWidth: 0 }}>
          {name}
        </Button>
        {page.path !== home && <IconButton size="small" onClick={() => close(page.path)}
          aria-label={text(`关闭${name}`, `Close ${name}`)} sx={{ mr: 0.25 }}>
          <Close sx={{ fontSize: 15 }} />
        </IconButton>}
      </Box>;
    })}
  </Box>;
}
