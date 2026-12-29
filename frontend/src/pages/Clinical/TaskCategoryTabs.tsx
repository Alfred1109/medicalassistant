import { useEffect, useRef, useState } from 'react';
import { Box, Button, Stack } from '@mui/material';
import { Link } from 'react-router-dom';
import { CLINICAL_QUEUES } from '../../config/appRoutes';
import { useInterface } from '../../interface/InterfaceProvider';
import { taskIcons } from './TaskGroupHeader';

export type TaskTabKey = (typeof CLINICAL_QUEUES)[number][0] | 'in_review' | 'overdue';

export function useTaskTabItems() {
  const { text, label } = useInterface();
  return [
    ...CLINICAL_QUEUES.map(([key, name]) => ({ key, title: label(name) })),
    { key: 'in_review' as const, title: text('随访审阅', 'Reviews') },
    { key: 'overdue' as const, title: text('逾期跟进', 'Overdue') },
  ];
}

export default function TaskCategoryTabs({
  basePath,
  activeKey,
  resetKey,
}: {
  basePath: string;
  activeKey: TaskTabKey;
  resetKey?: string;
}) {
  const { text } = useInterface();
  const taskPath = basePath + '/tasks';
  const tabItems = useTaskTabItems();
  const categoryNav = useRef<HTMLElement>(null);
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    const nav = categoryNav.current;
    const current = nav?.querySelector<HTMLElement>('a[aria-current="page"]');
    if (!nav || !current) return;
    const reveal = () => {
      const navRect = nav.getBoundingClientRect();
      const itemRect = current.getBoundingClientRect();
      if (itemRect.left < navRect.left) nav.scrollLeft -= navRect.left - itemRect.left;
      else if (itemRect.right > navRect.right) nav.scrollLeft += itemRect.right - navRect.right;
    };
    const observer = new ResizeObserver(reveal);
    observer.observe(current);
    return () => observer.disconnect();
  }, [activeKey, resetKey, expanded]);

  return (
    <Box sx={{ minWidth: 0 }}>
      <Stack
        ref={categoryNav}
        component="nav"
        id="task-categories"
        direction="row"
        aria-label={text('任务分类', 'Task categories')}
        sx={{
          minWidth: 0, maxWidth: '100%', overflowX: 'auto', gap: 0.5,
          flexWrap: expanded ? 'wrap' : 'nowrap',
          scrollbarWidth: 'thin', scrollSnapType: 'x mandatory',
        }}
      >
        {tabItems.map(({ key, title }) => {
          const active = activeKey === key;
          const to = taskPath + '?queue=' + key;
          const iconMeta = taskIcons[key as keyof typeof taskIcons];
          const Icon = iconMeta?.Icon;
          const tone = iconMeta?.tone;
          return (
            <Button
              key={key}
              component={Link}
              to={to}
              startIcon={Icon ? <Icon sx={{ color: active ? 'inherit' : tone ? `var(--rehab-${tone})` : undefined }} /> : undefined}
              aria-current={active ? 'page' : undefined}
              sx={{
                minHeight: 44, flex: '1 1 0', scrollSnapAlign: 'start', whiteSpace: 'nowrap', px: 1,
                '@container workspace (max-width: 48rem)': {
                  flex: '0 0 calc(50% - 2px)', fontSize: '0.875rem', px: 0.5, whiteSpace: 'normal',
                },
                '@container workspace (max-width: 16rem)': { flexBasis: '100%' },
                fontWeight: 600,
                color: 'text.secondary',
                '&:focus-visible': { outline: '2px solid', outlineColor: 'primary.main', outlineOffset: '-2px' },
                '&[aria-current]': { bgcolor: 'primary.main', color: 'primary.contrastText', borderColor: 'primary.main' },
              }}
            >
              {title}
            </Button>
          );
        })}
      </Stack>
      <Button
        variant="text"
        aria-expanded={expanded}
        aria-controls="task-categories"
        onClick={() => setExpanded(open => !open)}
        sx={{
          display: 'none',
          '@container workspace (max-width: 48rem)': { display: 'flex' },
          minHeight: 44, ml: 'auto', px: 0.5, fontSize: '0.875rem',
        }}
      >
        {expanded ? text('收起分类', 'Show fewer') : text('查看全部分类', 'All categories')}
      </Button>
    </Box>
  );
}
