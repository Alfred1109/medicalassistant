import WorkspaceHeading from '../../components/common/WorkspaceHeading';
import { fileSections, patientFile } from './patientFile';
import React, { useState } from 'react';
import { formatAppDate } from '../../utils/dateTime';
import { timelineMeasurement } from '../../utils/healthTimeline';
import { useSelector } from 'react-redux';
import { Link, useSearchParams } from 'react-router-dom';
import {
  Box,
  Accordion,
  AccordionSummary,
  AccordionDetails,
  Typography,
  Paper,
  Tabs,
  Tab,
  Divider,
  List,
  ListItem,
  ListItemText,
  Chip,
  CircularProgress,
  Button,
  Stack,
  TextField,
  MenuItem,
} from '@mui/material';
import type { RootState } from '../../store';
import { apiService } from '../../services/api';
import apiClient from '../../services/apiClient';
import type { FollowUpRecord } from '../../types/followup';
import { getFollowUpStatusInfo, getFollowUpStatusBadge, getFollowUpSummaryRows, getFollowUpTypeLabel } from '../../constants/followup';
import { useInterface } from '../../interface/InterfaceProvider';
import { summarizeWeeklyHealth, WeeklyHealthSummary, weeklyHealthItemTypes, weeklyHealthWindow, weeklyTimelineLimit } from './WeeklyHealthSummary';

// GET /api/health-records 返回的 HealthRecordResponse 关键字段
// （见 backend/app/schemas/health_record.py，content 为字符串，tags / attachments 为数组）
interface HealthRecordItem {
  id: string;
  patient_id?: string;
  record_type?: string;
  title: string;
  content?: string;
  created_by?: string;
  tags?: string[];
  created_at?: string;
  updated_at?: string;
}

// GET /api/health-records/timeline/{patient_id} 返回的 HealthTimelineItem 字段
interface HealthTimelineItem {
  id: string;
  item_type?: string;
  title: string;
  description?: string | null;
  timestamp?: string | null;
  data?: {
    original_timestamp?: string | null;
    source?: { view?: string; orphan?: boolean; ambiguous?: boolean };
    metadata?: { source?: string; quality_flags?: unknown; values?: Record<string, unknown> };
  };
}

// 患者端随访只读呈现（T73）：状态与小结均为后端 FollowUpRecordResponse 投影
const formatFollowUpDate = (value: string | null | undefined, text: (zh: string, en: string) => string) => formatDateTime(value) ?? text('时间未知', 'Time unknown');

// 时间显示：无效或缺失时间返回 null，避免渲染出 NaN/Invalid Date
const formatDateTime = (value?: string | null) => {
  if (!value) return null;
  return formatAppDate(value, 'minute', { invalid: '' }) || null;
};

// 面板内通用的加载中提示
const PanelLoading = () => {
  const { text } = useInterface();
  return (
  <Box display="flex" justifyContent="center" alignItems="center" py={4}>
    <CircularProgress size={24} sx={{ mr: 1 }} />
    <Typography variant="body2" color="text.secondary">
      {text('加载中...', 'Loading...')}
    </Typography>
  </Box>
  );
};

// 面板内通用的错误提示
const PanelError = ({ text }: { text: string }) => (
  <Box textAlign="center" py={4}>
    <Typography variant="body2" color="error">
      {text}
    </Typography>
  </Box>
);

// 面板内通用的空数据提示
const PanelEmpty = ({ text }: { text: string }) => (
  <Box textAlign="center" py={4}>
    <Typography variant="body2" color="text.secondary">
      {text}
    </Typography>
  </Box>
);

const sections = ['timeline', 'weekly', 'records', 'follow-ups'] as const;
// Match generated fields only; preserve free text and source snapshots.
function timelineCopy(item: HealthTimelineItem, text: (zh: string, en: string) => string) {
  const { item_type: type } = item;
  let { title, description } = item;
  const group = Object.values(sourceFilters).find(filter => filter.types.includes(type ?? ''));
  let category = group ? text(group.zh, group.en) : type?.startsWith('health_data_')
    ? text('健康测量', 'Health measurements') : undefined;
  if (type === 'follow_up') {
    const channel = title.match(/^([a-z_]+) 随访$/)?.[1];
    const status = description?.match(/^随访状态: ([a-z_]+)$/)?.[1];
    if (channel) {
      const label = getFollowUpTypeLabel(channel);
      title = label === channel ? text('随访', 'Follow-up') : label;
      category = undefined;
    }
    if (status) {
      const state = getFollowUpStatusInfo(status).label;
      description = state === status ? text('状态待确认', 'Status unknown') : state;
    }
  }
  if (type === 'rehabilitation_assessment') {
    if (description === 'initial') description = text('初次评估', 'Initial assessment');
    if (description === 'follow_up') description = text('随访评估', 'Follow-up assessment');
    if (description === 'final') description = text('末次评估', 'Final assessment');
  }
  if (type === 'health_record' && description === 'other 记录') description = text('其他记录', 'Other record');
  return { title, description, category: title === category ? undefined : category };
}

const sourceFilters: Record<string, { zh: string; en: string; types: string[] }> = {
  all: { zh: '全部来源', en: 'All sources', types: [] },
  records: { zh: '医护档案', en: 'Clinical records', types: ['health_record'] },
  measurements: { zh: '健康测量', en: 'Health measurements', types: ['vital_sign', 'lab_result', 'health_data_activity', 'health_data_sleep', 'health_data_diet'] },
  followups: { zh: '随访', en: 'Follow-ups', types: ['follow_up'] },
  assessments: { zh: '康复评估', en: 'Rehabilitation assessments', types: ['rehabilitation_assessment', 'icf_assessment'] },
  medication: { zh: '用药记录', en: 'Medication records', types: ['medication'] },
};

function PatientHealth({ accountId }: { accountId: string }) {
  const { text } = useInterface();
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedSection = searchParams.get('section');
  const section = sections.find(value => value === requestedSection) ?? 'timeline';
  const timelineView = searchParams.get('view') === 'history' ? 'history' : 'current';
  const sourceFilter = Object.keys(sourceFilters).find(value => value === searchParams.get('source')) ?? 'all';
  const rawPage = Number(searchParams.get('page'));
  const timelinePage = Number.isSafeInteger(rawPage) && rawPage > 1 && rawPage <= 201 ? rawPage - 1 : 0;
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [reload, setReload] = useState(0);
  const [records, setRecords] = useState<HealthRecordItem[]>([]);
  const [timeline, setTimeline] = useState<HealthTimelineItem[]>([]);
  const [weekly, setWeekly] = useState<ReturnType<typeof summarizeWeeklyHealth> | null>(null);
  const [followUps, setFollowUps] = useState<FollowUpRecord[]>([]);

  const updateSearch = (key: string, value: string | null) => {
    setSearchParams(previous => {
      const next = new URLSearchParams(previous);
      if (value === null) next.delete(key);
      else next.set(key, value);
      if (key !== 'page') next.delete('page');
      return next;
    }, { replace: true });
  };

  React.useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setLoading(true);
    setError(false);

    const loadData = async () => {
      const context = await apiClient.get<{ patient_id: string }>('/health-records/patient-context', { signal });
      if (!context || typeof context.patient_id !== 'string' || !context.patient_id) throw new Error('invalid patient context');
      if (signal.aborted) return;
      if (section === 'records') {
        const { data } = await apiService.getHealthRecords(context.patient_id);
        if (!Array.isArray(data)) throw new Error('invalid records');
        if (!signal.aborted) setRecords(data);
      } else if (section === 'follow-ups') {
        const { data } = await apiService.getFollowUps(context.patient_id);
        if (!Array.isArray(data)) throw new Error('invalid follow-ups');
        if (!signal.aborted) setFollowUps(data);
      } else {
        const week = section === 'weekly' ? weeklyHealthWindow() : null;
        const params = week
          ? new URLSearchParams({ view: 'current', start_date: week.start, end_date: week.end, limit: String(weeklyTimelineLimit) })
          : new URLSearchParams({ view: timelineView, skip: String(timelinePage * 50), limit: '50' });
        (week ? weeklyHealthItemTypes : sourceFilters[sourceFilter].types).forEach(value => params.append('item_types', value));
        const items = await apiClient.get<HealthTimelineItem[]>(`/health-records/timeline/${encodeURIComponent(context.patient_id)}`, { params, signal });
        if (!Array.isArray(items)) throw new Error('invalid timeline');
        if (!signal.aborted) {
          if (week) setWeekly(summarizeWeeklyHealth(items, week));
          else setTimeline(items);
        }
      }
    };

    loadData().catch(() => { if (!signal.aborted) setError(true); })
      .finally(() => { if (!signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [accountId, section, timelineView, timelinePage, sourceFilter, reload]);

  return (
    <Box>
      <WorkspaceHeading mb={0} title={text('健康档案', 'Health records')} />
      <Stack component="nav" aria-label={text('个人资料与报告','My files and reports')} direction="row" flexWrap="wrap" useFlexGap gap={1} mt={1.5}>
        {fileSections.filter(item => ['intake','reports','voice'].includes(item.tab)).map(item => <Button key={item.tab} component={Link} variant="outlined"
          to={patientFile(item.tab)} sx={{ minHeight:44 }}>{text(item.zh,item.en)}</Button>)}
      </Stack>
      {section === 'records' && <Button component={Link} to={patientFile('portrait')}>{text('查看病例记录','View case records')}</Button>}
      <Paper sx={{ width: '100%', mt: 2 }}>
        <Tabs value={section} onChange={(_, value: string) => updateSearch('section', value)}
          variant="scrollable" scrollButtons="auto" allowScrollButtonsMobile aria-label={text('健康内容', 'Health sections')}>
          <Tab value="timeline" label={text('健康时间线', 'Health timeline')} />
          <Tab value="weekly" label={text('近 7 天概览', '7-day overview')} />
          <Tab value="records" label={text('医护档案', 'Clinical records')} />
          <Tab value="follow-ups" label={text('随访安排', 'Follow-up schedule')} />
        </Tabs>
        <Box sx={{ p: { xs: 1.5, sm: 3 } }}>
            {section === 'timeline' && <Accordion disableGutters elevation={0} sx={{ mb: 1, bgcolor: 'action.hover', '&:before': { display: 'none' } }}>
              <AccordionSummary expandIcon={<span aria-hidden="true">⌄</span>}>
                <Box>
                  <Typography>{text('筛选时间线', 'Filter timeline')}</Typography>
                  <Typography variant="body2" color="text.secondary">{timelineView === 'history' ? text('只读历史快照', 'Read-only history snapshots') : text('当前记录', 'Current records')} · {text(sourceFilters[sourceFilter].zh, sourceFilters[sourceFilter].en)}</Typography>
                </Box>
              </AccordionSummary>
              <AccordionDetails>
                <Stack direction={{ xs: 'column', sm: 'row' }} gap={1.5} mb={1}>
                  <TextField select size="small" label={text('记录视图', 'Record view')} value={timelineView}
                    onChange={event => updateSearch('view', event.target.value)} sx={{ minWidth: 0, flex: 1 }}>
                    <MenuItem value="current">{text('当前记录', 'Current records')}</MenuItem>
                    <MenuItem value="history">{text('只读历史快照', 'Read-only history snapshots')}</MenuItem>
                  </TextField>
                  <TextField select size="small" label={text('记录来源', 'Record source')} value={sourceFilter}
                    onChange={event => updateSearch('source', event.target.value)} sx={{ minWidth: 0, flex: 1 }}>
                    {Object.entries(sourceFilters).map(([value, source]) => <MenuItem key={value} value={value}>{text(source.zh, source.en)}</MenuItem>)}
                  </TextField>
                </Stack>
              </AccordionDetails>
            </Accordion>}
            {section === 'timeline' && <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
              {timelineView === 'history'
                ? text('历史快照保留当时记录，可能与当前事实不同；包含已删除来源的原快照。', 'History snapshots preserve records as they were and may differ from current records. They include original snapshots from deleted sources.')
                : text('按最近更新排序', 'By last update')}
            </Typography>}
            {loading ? (
              <PanelLoading />
            ) : error ? (
              <Box>
                <PanelError text={text('当前内容加载失败，请重试。', 'Could not load this section. Please retry.')} />
                <Button onClick={() => setReload(value => value + 1)}>{text('重试', 'Retry')}</Button>
              </Box>
            ) : section === 'weekly' ? (
              weekly && <WeeklyHealthSummary summary={weekly} onTimeline={() => setSearchParams(previous => {
                const next = new URLSearchParams(previous);
                next.set('section', 'timeline');
                ['view', 'source', 'page'].forEach(key => next.delete(key));
                return next;
              }, { replace: true })} />
            ) : section === 'follow-ups' ? (
              // 随访安排（只读，T73）：状态徽章区分系统自动/手工来源，含随访小结
              followUps.length === 0 ? (
                <PanelEmpty text={text('暂无随访安排', 'No follow-ups are scheduled.')} />
              ) : (
                <List>
                  {followUps.map((item, index) => {
                    const summaryRows = getFollowUpSummaryRows(item.followup_summary);
                    return (
                      <React.Fragment key={item.id ?? `followup-${index}`}>
                        <ListItem alignItems="flex-start" sx={{ px: 0 }}>
                          <ListItemText
                            secondaryTypographyProps={{ component: 'div' }}
                            primary={
                              <Box display="flex" justifyContent="space-between" alignItems="center" flexWrap="wrap">
                                <Box display="flex" alignItems="center">
                                  <Typography variant="subtitle1">{getFollowUpTypeLabel(item.follow_up_type)}</Typography>
                                  <Chip
                                    label={getFollowUpStatusBadge(item).label}
                                    size="small"
                                    color={getFollowUpStatusBadge(item).color}
                                    sx={{ ml: 1 }}
                                  />
                                </Box>
                                <Typography variant="body2" color="text.secondary">
                                  {text('计划：', 'Scheduled: ')}{formatFollowUpDate(item.scheduled_date, text)}
                                  {item.actual_date ? ` · ${text('完成：', 'Completed: ')}${formatFollowUpDate(item.actual_date, text)}` : ''}
                                </Typography>
                              </Box>
                            }
                            secondary={
                              <>
                                {item.description && (
                                  <Typography variant="body2" component="span" color="text.primary" sx={{ display: 'block', mt: 0.5, whiteSpace: 'pre-wrap' }}>
                                    {item.description}
                                  </Typography>
                                )}
                                {summaryRows.length > 0 && (
                                  <Box mt={1}>
                                    <Typography variant="caption" color="text.secondary">{text('随访小结', 'Follow-up summary')}</Typography>
                                    {summaryRows.map(row => (
                                      <Typography key={row.label} variant="body2" component="span" color="text.primary" sx={{ display: 'block', whiteSpace: 'pre-wrap' }}>
                                        {row.label}：{row.value}
                                      </Typography>
                                    ))}
                                  </Box>
                                )}
                              </>
                            }
                          />
                        </ListItem>
                        {index < followUps.length - 1 && <Divider variant="inset" component="li" />}
                      </React.Fragment>
                    );
                  })}
                </List>
              )
            ) : section === 'records' ? (
              // 健康档案列表（真实数据）
              records.length === 0 ? (
                <PanelEmpty text={text('暂无健康档案记录', 'No health record entries yet.')} />
              ) : (
                <List>
                  {records.map((record, index) => (
                    <React.Fragment key={record.id ?? `record-${index}`}>
                      <ListItem alignItems="flex-start" sx={{ px: 0 }}>
                        <ListItemText
                          secondaryTypographyProps={{ component: 'div' }}
                          primary={
                            <Box display="flex" justifyContent="space-between" alignItems="center" flexWrap="wrap">
                              <Box display="flex" alignItems="center">
                                <Typography variant="subtitle1">{record.title}</Typography>
                                {record.record_type && (
                                  <Chip
                                    label={record.record_type}
                                    size="small"
                                    color="primary"
                                    variant="outlined"
                                    sx={{ ml: 1 }}
                                  />
                                )}
                              </Box>
                              <Typography variant="body2" color="text.secondary">
                                {formatDateTime(record.created_at) ?? text('时间未知', 'Time unknown')}
                              </Typography>
                            </Box>
                          }
                          secondary={
                            <>
                              {record.content && (
                                <Typography
                                  variant="body2"
                                  component="span"
                                  color="text.primary"
                                  sx={{ display: 'block', mt: 0.5, whiteSpace: 'pre-wrap' }}
                                >
                                  {record.content}
                                </Typography>
                              )}
                              {(record.tags ?? []).length > 0 && (
                                <Box mt={1}>
                                  {record.tags!.map((tag, tagIndex) => (
                                    <Chip key={tagIndex} label={tag} size="small" sx={{ mr: 0.5, mb: 0.5 }} />
                                  ))}
                                </Box>
                              )}
                            </>
                          }
                        />
                      </ListItem>
                      {index < records.length - 1 && <Divider variant="inset" component="li" />}
                    </React.Fragment>
                  ))}
                </List>
              )
            ) : (
              // 健康时间线（真实数据）
              timeline.length === 0 ? (
                <PanelEmpty text={text('暂无健康时间线数据', 'No health timeline data yet.')} />
              ) : (
                <List>
                  {timeline.map((item, index) => {
                    const copy = timelineCopy(item, text);
                    return (
                      <React.Fragment key={item.id ?? `timeline-${index}`}>
                        <ListItem alignItems="flex-start" sx={{ px: 0 }}>
                          <ListItemText
                            secondaryTypographyProps={{ component: 'div' }}
                            primary={
                              <Box display="flex" justifyContent="space-between" alignItems="center" flexWrap="wrap">
                                <Box display="flex" alignItems="center">
                                  <Typography variant="subtitle1">{copy.title}</Typography>
                                  {copy.category && (
                                    <Chip
                                      label={copy.category}
                                      size="small"
                                      color="secondary"
                                      variant="outlined"
                                      sx={{ ml: 1 }}
                                    />
                                  )}
                                </Box>
                                <Typography variant="body2" color="text.secondary">
                                  {formatDateTime(item.timestamp) ?? text('时间未知', 'Time unknown')}
                                </Typography>
                              </Box>
                            }
                            secondary={
                              <>
                                <Typography variant="body2" component="span" color="text.primary">
                                  {item.data?.source?.view === 'history' ? `${item.data.source.ambiguous ? text('来源关联有歧义的历史快照', 'Historical snapshot with ambiguous source links') : item.data.source.orphan ? text('来源已缺失的历史快照', 'Orphaned historical snapshot') : text('历史快照', 'Historical snapshot')}: ` : ''}{timelineMeasurement(item.data?.metadata?.values) ?? copy.description}
                                </Typography>
                                {item.data?.original_timestamp && formatDateTime(item.data.original_timestamp) !== formatDateTime(item.timestamp) &&
                                  <Typography variant="caption" component="span" display="block">
                                    {text('原始记录时间 ', 'Original record time ')}{formatDateTime(item.data.original_timestamp)}
                                  </Typography>}
                                {item.data?.metadata?.source && <Typography variant="caption" component="span" display="block">{text('来源：', 'Source: ')}{item.data.metadata.source}</Typography>}
                                {Array.isArray(item.data?.metadata?.quality_flags) && item.data.metadata.quality_flags.length > 0 && <Typography variant="body2" component="span" display="block" color="warning.main">{text('读数质量待核实：', 'Reading quality needs review: ')}{item.data.metadata.quality_flags.map(String).join('、')}</Typography>}
                                {item.data?.metadata?.quality_flags != null && !Array.isArray(item.data.metadata.quality_flags) && <Typography variant="body2" component="span" display="block" color="warning.main">{text('读数质量标志格式异常，请核实原始记录。', 'Reading quality flags have an invalid format. Check the original record.')}</Typography>}
                              </>
                            }
                          />
                        </ListItem>
                        {index < timeline.length - 1 && <Divider variant="inset" component="li" />}
                      </React.Fragment>
                    );
                  })}
                </List>
              )
            )}
            {section === 'timeline' && (timelinePage > 0 || timeline.length >= 50) && <Box sx={{ mt: 1, display:'flex', gap:1, flexWrap:'wrap', alignItems:'center' }}>
              <Button disabled={loading || timelinePage === 0} onClick={() => updateSearch('page', String(timelinePage))}>{text('上一页', 'Previous')}</Button>
              <Typography component="span" variant="body2">{text(`第 ${timelinePage + 1} 页`, `Page ${timelinePage + 1}`)}</Typography>
              <Button disabled={loading || error || timeline.length < 50 || timelinePage >= 200} onClick={() => updateSearch('page', String(timelinePage + 2))}>{text('下一页', 'Next')}</Button>
            </Box>}
          </Box>
      </Paper>
      <Stack direction="row" flexWrap="wrap" gap={0.5} mt={2}>
        <Button component={Link} to="/app/patient/daily-records">{text('日常记录', 'Daily log')}</Button>
        <Button component={Link} to="/app/patient/health-status">{text('指标与预警', 'Indicators and alerts')}</Button>
        <Button component={Link} to="/app/patient/devices">{text('设备与采集记录', 'Devices and readings')}</Button>
      </Stack>
    </Box>
  );
}

export default function HealthRecords() {
  const actor = useSelector((state: RootState) => state.auth.user);
  return actor ? <PatientHealth key={actor.id} accountId={actor.id} /> : null;
}
