import { Box, Button, MenuItem, TextField, Typography } from '@mui/material';
import { useInterface } from '../../interface/InterfaceProvider';

type Props = {
  title: string;
  values: (string | undefined)[];
  selected: string | null;
  onSelect: (key: string | null) => void;
  label?: (key: string) => string;
};

// The admin APIs return a slice, not institution-wide totals. Never count missing data as zero.
export default function DirectoryGroups({ title, values, selected, onSelect, label }: Props) {
  const {text} = useInterface();
  const counts = new Map<string, number>();
  for (const value of values) {
    const key = value || '';
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  if (selected !== null && !counts.has(selected)) counts.set(selected, 0);
  const options = [
    { value: null, name: text('全部', 'All'), count: values.length },
    ...Array.from(counts, ([value, count]) => ({
      value, count, name: value ? (label?.(value) || value) : text('未标注', 'Unspecified'),
    })),
  ];
  const caption = text('当前列表 · ', 'Loaded list · ') + title;
  if (options.length > 7) {
    return <TextField select fullWidth size="small" label={caption} sx={{ mb: 2 }}
      value={options.findIndex(item => item.value === selected)}
      onChange={e => onSelect(options[Number(e.target.value)].value)}>
      {options.map(({ name, count }, i) => <MenuItem key={i} value={i}>{name} · {count}</MenuItem>)}
    </TextField>;
  }
  return <Box role="group" aria-label={caption} sx={{ mb: 2 }}>
    <Typography variant="body2" color="text.secondary" mb={1}>{caption}</Typography>
    <Box sx={{ display:'flex', flexWrap:'wrap', gap:1 }}>
      {options.map(({value, name, count}) =>
        <Button key={JSON.stringify(value)} aria-pressed={selected === value} onClick={() => onSelect(value)}
          sx={{ gap:1, minHeight:44, px:1.5, overflowWrap:'anywhere', border:1, borderColor:'divider',
            bgcolor:'background.paper', color:'text.primary',
            '&[aria-pressed=true]': { bgcolor:'var(--rehab-accent-soft)', borderColor:'primary.main', color:'primary.main' } }}>
          {name}<Box component="span" sx={{fontVariantNumeric:'tabular-nums'}}>{count}</Box>
        </Button>)}
    </Box>
  </Box>;
}
