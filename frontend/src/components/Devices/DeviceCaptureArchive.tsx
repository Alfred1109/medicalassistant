import React, { useEffect, useRef, useState } from 'react';
import { Alert, Box, Button, Chip, CircularProgress, Dialog, DialogContent, DialogTitle, IconButton, Paper, Stack,
  Tab, Tabs, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, TextField, Typography } from '@mui/material';
import { deviceGateway, DeviceDataItem } from '../../services/deviceService';
import { useInterface } from '../../interface/InterfaceProvider';
import { formatAppDate } from '../../utils/dateTime';
import { READING_TYPES, displayReadingValue } from './recordDisplay';

const EcgWaveform: React.FC<{ samples: unknown[] }> = ({ samples }) => {
  if (samples.length < 2 || !samples.every((value): value is number => typeof value === 'number' && Number.isFinite(value))) {
    return <Typography color="text.secondary">这条记录缺少完整可绘制的波形。</Typography>;
  }
  const width = 1000, height = 220;
  const columns = Math.min(samples.length, width);
  const points: number[] = [];
  let low = samples[0], high = low;
  for (let col = 0; col < columns; col++) {
    const first = Math.floor(col * samples.length / columns);
    const end = Math.floor((col + 1) * samples.length / columns);
    let min = first, max = first;
    for (let i = first + 1; i < end; i++) {
      if (samples[i] < samples[min]) min = i;
      if (samples[i] > samples[max]) max = i;
    }
    low = Math.min(low, samples[min]);
    high = Math.max(high, samples[max]);
    // Keep short peaks at their actual sample positions when reducing to screen resolution.
    for (const index of [first, Math.min(min, max), Math.max(min, max), end - 1]) {
      if (index !== points.at(-1)) points.push(index);
    }
  }
  const span = high - low;
  const path = points.map((index, step) => {
    const x = index * width / (samples.length - 1);
    const ratio = Number.isFinite(span) ? (samples[index] - low) / (span || 1) : (samples[index] / 2 - low / 2) / (high / 2 - low / 2);
    const y = span === 0 ? height / 2 : height - ratio * (height - 24) - 12;
    return (step ? 'L' : 'M') + x.toFixed(1) + ',' + y.toFixed(1);
  }).join(' ');
  return <Box>
    <Box sx={{ overflowX: 'auto' }}><svg width="100%" viewBox={`0 0 ${width} ${height}`} role="img" aria-label="ECG 原始样本波形，横轴为样本序号">
      <path d={path} fill="none" stroke="var(--rehab-chart)" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
    </svg></Box>
    <Typography variant="caption" color="text.secondary">原始采样值；横轴仅表示样本顺序，不代表时间，未应用设备校准。绘图显示 {points.length} 点，记录共 {samples.length} 个数值样本。</Typography>
  </Box>;
};

const formatDate = (value?: string | null) =>
  formatAppDate(value, 'locale', { empty: '—', invalid: value ? String(value) : '—', assumeUtc: true });

const isWatchEcg = (record: DeviceDataItem) => record.data_type === 'veepoo_history' && record.metadata?.kind === 'ecgRecord';
const isEcg = (record: DeviceDataItem) => record.data_type === 'ecg_waveform' || isWatchEcg(record);

function ecgSamples(record: DeviceDataItem): unknown[] {
  if (!Array.isArray(record.value)) return [];
  const result: unknown[] = [];
  const field = isWatchEcg(record) ? 'wavefrom' : 'samples';
  for (const packet of record.value) {
    const samples = packet?.[field];
    if (!Array.isArray(samples) || !samples.length || result.length + samples.length > 120000) return [];
    for (const sample of samples) result.push(sample);
  }
  return result;
}

function watchTime(record: DeviceDataItem): string | undefined {
  const value = record.metadata?.watch_record_time ?? (Array.isArray(record.value) ? record.value[0]?.time : undefined);
  if (typeof value !== 'string' || !/^\d{4}(?:-\d{1,2}){2}(?:-\d{1,2}-\d{1,2}-\d{1,2}|T\d{2}:\d{2}:\d{2})$/.test(value)) {
    return undefined;
  }
  const parts = value.split(/[-T:]/).map(part => part.padStart(2, '0'));
  const [year, month, day, hour, minute, second] = parts.map(Number);
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  if (!year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day || hour > 23 || minute > 59 || second > 59) return undefined;
  return `${parts.slice(0, 3).join('-')} ${parts.slice(3).join(':')}`;
}

function archivePreview(record: DeviceDataItem) {
  if (!Array.isArray(record.value)) return record.value;
  return record.value.slice(0, 50).map((entry) => {
    if (!isEcg(record)) return entry;
    const key = isWatchEcg(record) ? 'wavefrom' : 'samples';
    if (!Array.isArray(entry?.[key])) return entry;
    return { ...entry, [key]: entry[key].slice(0, 30), samples_truncated: entry[key].length > 30 };
  });
}

const batchNames: Record<string, string> = {
  daily: '日常数据', sleep: '睡眠', steps: '步数', stepActivity: '步数、距离和热量',
  temperatureHistory: '自动体温', manual: '手动测量', bodyCompositionRecord: '身体成分历史',
  motionRecord: '运动历史', bloodComponents: '血液成分', glucose: '手环血糖估计',
  bodyComposition: '身体成分', microExam: '微体检',
};
const watchFields: Record<string, string> = {
  day: '日期', date: '日期', time: '时间', startTime: '开始时间', endTime: '结束时间',
  heartRate: '心率', step: '步数', steps: '步数', stepCount: '步数', calories: '热量', distance: '距离',
  bloodOxygen: '血氧', bodyTemperature: '体温', sleepScore: '睡眠评分',
  highPressure: '收缩压', lowPressure: '舒张压', bloodPressureHigh: '收缩压', bloodPressureLow: '舒张压',
  bloodSugar: '手环血糖估计', bloodGlucose: '手环血糖估计', pressure: '压力',
};

function WatchBatchEntries({ entries }: { entries: unknown[] }) {
  const { text } = useInterface();
  const [page, setPage] = useState(0);
  const perPage = 10;
  return <Stack spacing={1}>
    {entries.slice(page * perPage, (page + 1) * perPage).map((entry, index) => {
      const fields = entry && typeof entry === 'object' && !Array.isArray(entry)
        ? Object.entries(entry).filter(([key, value]) => Object.prototype.hasOwnProperty.call(watchFields, key)
          && (typeof value === 'number' || typeof value === 'string')) : [];
      return <Box key={index} sx={{ borderBottom: 1, borderColor: 'divider', py: 1 }}>
        <Typography variant="subtitle2">{text('记录', 'Record')} {page * perPage + index + 1}</Typography>
        {fields.map(([key, value]) => <Typography key={key} variant="body2">{watchFields[key]} · {String(value)}</Typography>)}
        <details><summary>{text('查看设备原始字段', 'View original fields')}</summary>
          <Box component="pre" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: 300, overflow: 'auto' }}>{JSON.stringify(entry, null, 2)}</Box>
        </details>
      </Box>;
    })}
    {entries.length > perPage && <Stack direction="row" alignItems="center" spacing={1}>
      <Button disabled={!page} onClick={() => setPage(page - 1)}>{text('上一页', 'Previous')}</Button>
      <Typography variant="body2">{page + 1} / {Math.ceil(entries.length / perPage)}</Typography>
      <Button disabled={(page + 1) * perPage >= entries.length} onClick={() => setPage(page + 1)}>{text('下一页', 'Next')}</Button>
    </Stack>}
  </Stack>;
}

function recordLabel(row: DeviceDataItem) {
  if (isEcg(row)) return isWatchEcg(row) ? '手表历史心电' : '实时心电';
  if (row.data_type === 'veepoo_history') {
    const kind = row.metadata?.kind;
    return Object.prototype.hasOwnProperty.call(batchNames, kind) ? batchNames[kind] : '手表历史记录';
  }
  return READING_TYPES[row.data_type] || row.data_type;
}

type Archive = 'ecg' | 'history' | 'capture';
const pageSize = 12;

const OVERVIEW_SLOTS: { key: string; label: string; tab: Archive; kinds: string[] }[] = [
  { key: 'daily', label: '日常(心率/步数/血氧)', tab: 'history', kinds: ['daily', 'steps', 'stepActivity'] },
  { key: 'sleep', label: '睡眠', tab: 'history', kinds: ['sleep'] },
  { key: 'manual', label: '血压/手动测量', tab: 'history', kinds: ['manual'] },
  { key: 'temperatureHistory', label: '自动体温', tab: 'history', kinds: ['temperatureHistory'] },
  { key: 'glucose', label: '血糖估计', tab: 'history', kinds: ['glucose', 'bloodComponents'] },
  { key: 'ecg', label: '心电波形', tab: 'ecg', kinds: [] },
];

export default function DeviceCaptureArchive({ deviceId, rangeDays }: { deviceId: string; rangeDays?: number }) {
  const { text } = useInterface();
  const [tab, setTab] = useState<Archive>('ecg');
  const [kindFilter, setKindFilter] = useState<string>('');
  const [overviewRows, setOverviewRows] = useState<{ ecg: DeviceDataItem[]; history: DeviceDataItem[] }>({ ecg: [], history: [] });
  const [input, setInput] = useState('');
  const [query, setQuery] = useState('');
  const [records, setRecords] = useState<DeviceDataItem[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [selectedArchive, setSelectedArchive] = useState<DeviceDataItem | null>(null);
  const [archiveDetail, setArchiveDetail] = useState<DeviceDataItem | null>(null);
  const [archiveLoading, setArchiveLoading] = useState(false);
  const [archiveError, setArchiveError] = useState('');
  const listRequest = useRef(0);
  const detailRequest = useRef(0);

  // 拉取最近元数据用于渲染核心指标总览卡片（不构造任何模拟数据）
  useEffect(() => {
    let cancelled = false;
    const range = rangeDays ? { start: new Date(Date.now() - rangeDays * 86400000).toISOString() } : {};
    Promise.all([
      deviceGateway.listArchiveMetadata(deviceId, 'ecg', range, { limit: 20 }).catch(() => [] as DeviceDataItem[]),
      deviceGateway.listArchiveMetadata(deviceId, 'history', range, { limit: 50 }).catch(() => [] as DeviceDataItem[]),
    ]).then(([ecg, history]) => {
      if (!cancelled) setOverviewRows({ ecg, history });
    });
    return () => { cancelled = true; };
  }, [deviceId, rangeDays]);

  const load = React.useCallback(async (beforeId?: string) => {
    const generation = ++listRequest.current;
    setLoading(true);
    setError('');
    if (!beforeId) { setRecords([]); setHasMore(false); }
    try {
      const range = tab !== 'capture' && rangeDays ? { start: new Date(Date.now() - rangeDays * 86400000).toISOString() } : {};
      const rows = await deviceGateway.listArchiveMetadata(deviceId, tab, range, {
        limit: pageSize + 1, beforeId, captureId: tab === 'capture' ? query : undefined,
      });
      if (generation !== listRequest.current) return;
      if (rows.some(row => row.device_id !== deviceId || !row.id || (tab === 'capture' && row.metadata?.capture_id !== query))) {
        throw new Error('记录与当前设备或采集编号不一致。');
      }
      setRecords(previous => beforeId ? [...previous, ...rows.slice(0, pageSize)] : rows.slice(0, pageSize));
      setHasMore(rows.length > pageSize);
    } catch (err) {
      if (generation === listRequest.current) setError(err instanceof Error ? err.message : '读取采集记录失败。');
    } finally {
      if (generation === listRequest.current) setLoading(false);
    }
  }, [deviceId, rangeDays, tab, query]);

  useEffect(() => {
    if (tab !== 'capture' || query) void load();
    else { setRecords([]); setHasMore(false); setLoading(false); setError(''); }
    return () => { listRequest.current += 1; detailRequest.current += 1; };
  }, [load, tab, query]);

  function closeDetail() {
    detailRequest.current += 1;
    setSelectedArchive(null);
    setArchiveDetail(null);
    setArchiveError('');
  }

  async function openRecord(record: DeviceDataItem) {
    const generation = ++detailRequest.current;
    setSelectedArchive(record);
    setArchiveDetail(null);
    setArchiveError('');
    setArchiveLoading(true);
    try {
      const detail = await deviceGateway.getObservation(deviceId, record.id);
      if (generation !== detailRequest.current) return;
      if (detail?.id !== record.id || detail.device_id !== deviceId || detail.data_type !== record.data_type
          || detail.metadata?.capture_id !== record.metadata?.capture_id) throw new Error('无法核对这条采集记录。');
      setArchiveDetail(detail);
    } catch (err) {
      if (generation === detailRequest.current) setArchiveError(err instanceof Error ? err.message : '读取详情失败。');
    } finally {
      if (generation === detailRequest.current) setArchiveLoading(false);
    }
  }

  const visibleRecords = tab === 'history' && kindFilter
    ? records.filter(row => {
      const slot = OVERVIEW_SLOTS.find(s => s.key === kindFilter);
      const kind = String(row.metadata?.kind || '');
      return slot ? slot.kinds.includes(kind) : kind === kindFilter;
    })
    : records;

  return <Paper variant="outlined" sx={{ p: 2, my: 2 }}>
    <Typography variant="h6" mb={1.5}>{text('设备数据总览与采集记录', 'Device overview & recordings')}</Typography>
    <Box sx={{ display: 'grid', gap: 1, mb: 2, gridTemplateColumns: { xs: 'repeat(2, minmax(0, 1fr))', sm: 'repeat(3, minmax(0, 1fr))', md: 'repeat(6, minmax(0, 1fr))' } }}>
      {OVERVIEW_SLOTS.map(slot => {
        const matched = slot.tab === 'ecg'
          ? overviewRows.ecg
          : overviewRows.history.filter(row => slot.kinds.includes(String(row.metadata?.kind || '')));
        const latest = matched[0];
        const active = (slot.tab === 'ecg' && tab === 'ecg') || (slot.tab === 'history' && tab === 'history' && kindFilter === slot.key);
        return (
          <Paper
            key={slot.key}
            variant="outlined"
            role="button"
            tabIndex={0}
            onClick={() => { setTab(slot.tab); setKindFilter(slot.tab === 'history' ? slot.key : ''); }}
            onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setTab(slot.tab); setKindFilter(slot.tab === 'history' ? slot.key : ''); } }}
            sx={{
              p: 1.25,
              cursor: 'pointer',
              borderColor: active ? 'primary.main' : 'divider',
              bgcolor: active ? 'action.hover' : 'background.paper',
              '&:hover': { bgcolor: 'action.hover' },
            }}
          >
            <Typography variant="caption" color="text.secondary" display="block" noWrap>{slot.label}</Typography>
            <Typography variant="body2" fontWeight={700} color={matched.length > 0 ? 'text.primary' : 'text.disabled'} sx={{ mt: 0.25 }}>
              {matched.length > 0 ? `${matched.length} 批` : text('暂无同步', 'No sync')}
            </Typography>
            <Typography variant="caption" color="text.secondary" display="block" noWrap>
              {latest ? formatDate(latest.timestamp).slice(0, 10) : '—'}
            </Typography>
          </Paper>
        );
      })}
    </Box>
    <Tabs value={tab} onChange={(_, next: Archive) => { setTab(next); if (next !== 'history') setKindFilter(''); }} variant="scrollable" sx={{ borderBottom: 1, borderColor: 'divider', mb: 1.5 }}>
      <Tab value="ecg" label={text('心电归档', 'ECG archive')} /><Tab value="history" label={text('手表历史', 'Watch history')} /><Tab value="capture" label={text('按采集编号查找', 'Find by capture ID')} />
    </Tabs>
    {tab === 'history' && (
      <Stack direction="row" spacing={0.75} flexWrap="wrap" useFlexGap sx={{ mb: 1.5 }}>
        <Chip size="small" label={text('全部类型', 'All')} variant={!kindFilter ? 'filled' : 'outlined'} color={!kindFilter ? 'primary' : 'default'} clickable onClick={() => setKindFilter('')} />
        {OVERVIEW_SLOTS.filter(s => s.tab === 'history').map(s => (
          <Chip key={s.key} size="small" label={s.label} variant={kindFilter === s.key ? 'filled' : 'outlined'} color={kindFilter === s.key ? 'primary' : 'default'} clickable onClick={() => setKindFilter(s.key)} />
        ))}
      </Stack>
    )}
    {tab === 'capture' && <Stack component="form" direction={{ xs: 'column', sm: 'row' }} spacing={1} sx={{ my: 2 }}
      onSubmit={event => { event.preventDefault(); const id = input.trim(); if (id === query) void load(); else setQuery(id); }}>
      <TextField size="small" label={text('小程序回执上的采集编号', 'Capture ID on the mini program receipt')} value={input} onChange={event => setInput(event.target.value)} inputProps={{ maxLength: 128 }} />
      <Button type="submit" variant="outlined" disabled={loading || !input.trim()}>{text('查找记录', 'Find records')}</Button>
    </Stack>}
    {error && <Alert severity="error" action={<Button onClick={() => load(records.length ? records.at(-1)?.id : undefined)}>{text('重试', 'Retry')}</Button>}>{error}</Alert>}
    {loading && <CircularProgress size={22} aria-label="正在读取采集记录" />}
    {(!loading && !error && !visibleRecords.length && (tab !== 'capture' || query)) && <Typography sx={{ my: 2 }} color="text.secondary">
      {tab === 'capture' ? '该设备未找到这个采集编号。' : kindFilter ? '当前分类暂未同步到记录。' : (rangeDays ? '近 ' + rangeDays + ' 天没有对应记录。' : '该设备暂无对应记录。')}</Typography>}
    {visibleRecords.length > 0 && <TableContainer><Table size="small"><TableHead><TableRow>
      <TableCell>{text('项目', 'Measurement')}</TableCell><TableCell>{text('手机记录时间', 'Recorded on phone')}</TableCell><TableCell>{text('手表测量时间', 'Measured on watch')}</TableCell><TableCell>{text('采集编号', 'Capture ID')}</TableCell><TableCell>{text('详情', 'Details')}</TableCell>
    </TableRow></TableHead><TableBody>{visibleRecords.map(row => <TableRow key={row.id}>
      <TableCell>{recordLabel(row)}
        {isEcg(row) && row.metadata?.sample_count != null && <Typography variant="caption" display="block">{row.metadata.sample_count} 个采样点</Typography>}
        {row.data_type === 'veepoo_history' && !isWatchEcg(row) && <Typography variant="caption" display="block">{row.metadata?.record_count ?? '—'} 条</Typography>}
      </TableCell><TableCell>{formatDate(row.timestamp)}</TableCell>
      <TableCell>{isWatchEcg(row) ? watchTime(row) || '—' : '—'}</TableCell><TableCell>{row.metadata?.capture_id || '—'}</TableCell>
      <TableCell><Button size="small" onClick={() => openRecord(row)}>{isEcg(row) ? text('查看波形', 'View waveform') : text('查看记录', 'View record')}</Button></TableCell>
    </TableRow>)}</TableBody></Table></TableContainer>}
    {hasMore && <Button disabled={loading} onClick={() => load(records.at(-1)?.id)}>{text('加载更早记录', 'Load older records')}</Button>}
    <Dialog open={!!selectedArchive} onClose={closeDetail} maxWidth="md" fullWidth>
      <DialogTitle sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        {selectedArchive ? recordLabel(selectedArchive) : '采集记录'}
        <IconButton aria-label="关闭详情" onClick={closeDetail}>×</IconButton>
      </DialogTitle>
      <DialogContent dividers>
        {selectedArchive && <Stack spacing={2}>
          <Typography variant="body2" color="text.secondary">
            {selectedArchive.data_type === 'veepoo_history' ? '手机读取时间' : '手机采集完成时间'}：{formatDate(selectedArchive.timestamp)}
          </Typography>
          <Typography variant="body2">保存时间：{formatDate(selectedArchive.created_at)}</Typography>
          {isWatchEcg(selectedArchive) && <Typography variant="body2">
            手表测量时间（手表时钟，时区未上报）：{watchTime(archiveDetail ?? selectedArchive) ?? '—'}
          </Typography>}
          {selectedArchive.metadata?.capture_id && <Typography variant="body2">采集编号：{selectedArchive.metadata.capture_id}</Typography>}
          {archiveLoading && <Box display="flex" justifyContent="center" py={2}><CircularProgress size={24} /></Box>}
          {archiveError && <Alert severity="error" action={<Button onClick={() => openRecord(selectedArchive)}>{text('重试', 'Retry')}</Button>}>{archiveError}</Alert>}
          {archiveDetail && isEcg(archiveDetail) && <EcgWaveform samples={ecgSamples(archiveDetail)} />}
          {archiveDetail?.data_type === 'veepoo_history' && !isWatchEcg(archiveDetail) && Array.isArray(archiveDetail.value)
            && <WatchBatchEntries key={archiveDetail.id} entries={archiveDetail.value} />}
          {archiveDetail && !Array.isArray(archiveDetail.value) && <Typography>{displayReadingValue(archiveDetail)}</Typography>}
          {archiveDetail && isEcg(archiveDetail) && <Box component="details">
            <summary>{text('原始数据与设备信息', 'Raw data and device information')}</summary>
            <Typography variant="caption" color="text.secondary">预览上限：50 条，每包 30 点</Typography>
            <Typography component="pre" variant="body2" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: 360, overflow: 'auto', bgcolor: 'action.hover', p: 1.5 }}>
              {JSON.stringify(archivePreview(archiveDetail), null, 2)}
            </Typography>
            <Typography component="pre" variant="caption" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
              {JSON.stringify(archiveDetail.metadata ?? {}, null, 2)}
            </Typography>
          </Box>}
        </Stack>}
      </DialogContent>
    </Dialog>
  </Paper>;
}
