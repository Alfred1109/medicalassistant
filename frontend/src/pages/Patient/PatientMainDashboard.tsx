import React from 'react';
import { formatAppDate } from '../../utils/dateTime';
import dashboardService, { type ActionableTodo } from '../../services/dashboardService';
import { deviceService, Device as DeviceInfo } from '../../services/deviceService';
import { notificationApi, Notification } from '../../services/notificationService';
import { rehabPublications, PublishedRehabPlan, PatientRehabFeedback } from '../../services/rehabPublications';
import { useInterface } from '../../interface/InterfaceProvider';
import {
  Box,
  Typography,
  Grid,
  Paper,
  Card,
  CardContent,
  Button,
  Divider,
  List,
  ListItem,
  ListItemText,
  ListItemIcon,
  ListItemAvatar,
  Avatar,
  CardActionArea,
  Chip,
  Stack,
  CircularProgress
} from '@mui/material';
import {
  ArrowForward as ArrowForwardIcon,
  ChatBubbleOutline as ChatIcon,
  CheckCircleOutline as CheckCircleIcon,
  DevicesOutlined as DeviceIcon,
  MedicalServicesOutlined as DoctorIcon,
  DescriptionOutlined as NoteIcon
} from '@mui/icons-material';
import { alpha } from '@mui/material/styles';
import { Link } from 'react-router-dom';
import { useSelector } from 'react-redux';
import type { RootState } from '../../store';

// 后端 health_metrics 为 MongoDB 原始文档，字段形状可能不固定，渲染时防御性取值
interface RawHealthMetric {
  id?: string;
  type?: string;
  name?: string;
  value?: string | number;
  unit?: string;
  status?: string;
  trend?: string;
  timestamp?: string;
  quality_flags?: string[];
  [key: string]: any;
}

// 设备列表直接复用 deviceService 的 Device 类型（与后端 DeviceResponse 字段对齐，snake_case）
// 通知数据类型复用 notificationService 的 Notification（与后端 Notification 模型对齐）

// 获取状态颜色
const getStatusColor = (status: string) => {
  switch (status) {
    case 'normal': return 'primary';
    case 'good': return 'success';
    case 'warning': return 'warning';
    case 'danger': return 'error';
    default: return 'primary';
  }
};

// 设备状态 → Avatar 颜色
const getDeviceStatusColor = (status?: string) => {
  switch (status) {
    case 'online': return 'success.main';
    case 'offline': return 'warning.main';
    case 'error': return 'error.main';
    default: return 'primary.main';
  }
};

// 面板内通用的加载中提示
const PanelLoading = ({ label }: { label: string }) => (
  <Box display="flex" justifyContent="center" alignItems="center" py={4}>
    <CircularProgress size={24} sx={{ mr: 1 }} />
    <Typography variant="body2" color="text.secondary">
      {label}
    </Typography>
  </Box>
);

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
  <Box textAlign="center" py={{ xs: 1.5, md: 4 }}>
    <Typography variant="body2" color="text.secondary">
      {text}
    </Typography>
  </Box>
);

function PatientHome() {
  const { text, preferences } = useInterface();
  const formatDateTime = (value?: string | null) => {
    if (!value) return null;
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return null;
    return preferences.language === 'en-US'
      ? new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short' }).format(date)
      : formatAppDate(date, 'minute');
  };
  const [loading, setLoading] = React.useState(true);
  const [notifications, setNotifications] = React.useState<Notification[]>([]);
  const [notificationsLoading, setNotificationsLoading] = React.useState(true);
  const [notificationsError, setNotificationsError] = React.useState(false);

  // 主面板各区块的真实数据状态
  const [healthMetrics, setHealthMetrics] = React.useState<RawHealthMetric[]>([]);
  const [healthMetricsError, setHealthMetricsError] = React.useState(false);
  const [todoLoading, setTodoLoading] = React.useState(true);
  const [todoReload, setTodoReload] = React.useState(0);
  const [todoItems, setTodoItems] = React.useState<ActionableTodo[]>([]);
  const [todoError, setTodoError] = React.useState(false);
  const [todoSourceErrors, setTodoSourceErrors] = React.useState<string[]>([]);
  const [rehabPlans, setRehabPlans] = React.useState<PublishedRehabPlan[]>([]);
  const [activePlanCount, setActivePlanCount] = React.useState(0);
  const [rehabPlansError, setRehabPlansError] = React.useState(false);
  const [recentFeedback, setRecentFeedback] = React.useState<Array<{ plan: PublishedRehabPlan; feedback: PatientRehabFeedback }>>([]);
  const [feedbackError, setFeedbackError] = React.useState(false);
  const [devices, setDevices] = React.useState<DeviceInfo[]>([]);
  const [devicesError, setDevicesError] = React.useState(false);

  // 加载通知数据
  React.useEffect(() => {
    // 获取通知
    const fetchNotifications = async () => {
      try {
        setNotificationsLoading(true);

        const response = await notificationApi.getNotifications({ limit: 5 });


        if (Array.isArray(response)) {
          setNotifications(response);
          setNotificationsError(false);
        } else {
          // 如果API返回为空，使用空数组
          setNotifications([]);
          setNotificationsError(false);
        }
      } catch {
        setNotifications([]);
        setNotificationsError(true);
      } finally {
        setNotificationsLoading(false);
      }
    };

    fetchNotifications();
  }, []);

  React.useEffect(() => {
    const controller = new AbortController();
    setTodoLoading(true);
    setTodoError(false);
    dashboardService.getTodoCenter(controller.signal).then(data => {
      if (controller.signal.aborted) return;
      if (!Array.isArray(data?.items)) throw new Error('Invalid task list');
      setTodoItems(data.items);
      setTodoSourceErrors(data.source_errors ?? []);
    }).catch(() => {
      if (!controller.signal.aborted) {
        setTodoItems([]);
        setTodoError(true);
      }
    }).finally(() => {
      if (!controller.signal.aborted) setTodoLoading(false);
    });
    return () => controller.abort();
  }, [todoReload]);

  // 一次性拉取主面板事实：健康指标 / 已发布康复方案 / 绑定设备。
  React.useEffect(() => {
    let cancelled = false;

    const loadData = async () => {
      const [metricsRes, plansRes, devicesRes] = await Promise.allSettled([
        dashboardService.getHealthMetrics() as unknown as Promise<RawHealthMetric[]>,
        rehabPublications.myPlans(0, 5),
        deviceService.getUserDevices(),
      ]);

      if (cancelled) return;

      // 健康指标
      if (metricsRes.status === 'fulfilled' && Array.isArray(metricsRes.value)) {
        setHealthMetrics(metricsRes.value);
        setHealthMetricsError(false);
      } else {
        setHealthMetrics([]);
        setHealthMetricsError(true);
      }

      if (plansRes.status === 'fulfilled' && Array.isArray(plansRes.value.data?.items)) {
        const plans = plansRes.value.data.items;
        setRehabPlans(plans);
        setActivePlanCount(plansRes.value.data.status_counts?.active ?? 0);
        setRehabPlansError(false);
        const feedbackPages = await Promise.allSettled(plans.map(plan => rehabPublications.feedback(plan.id, 0, 5)));
        if (cancelled) return;
        setFeedbackError(feedbackPages.some(result => result.status === 'rejected'));
        const reports = feedbackPages.flatMap((result, index) => result.status === 'fulfilled'
          ? result.value.data.items.map(feedback => ({ plan: plans[index], feedback })) : []);
        reports.sort((left, right) => Date.parse(right.feedback.performed_at) - Date.parse(left.feedback.performed_at));
        setRecentFeedback(reports.slice(0, 3));
      } else {
        setRehabPlans([]);
        setActivePlanCount(0);
        setRecentFeedback([]);
        setFeedbackError(false);
        setRehabPlansError(true);
      }

      // 绑定设备
      if (devicesRes.status === 'fulfilled' && Array.isArray(devicesRes.value)) {
        setDevices(devicesRes.value);
        setDevicesError(false);
      } else {
        setDevices([]);
        setDevicesError(true);
      }

      setLoading(false);
    };

    loadData();

    return () => {
      cancelled = true;
    };
  }, []);

  const nextTodo = todoItems[0];
  const taskAction = !todoLoading && nextTodo ? {
    title: nextTodo.title,
    label: nextTodo.type === 'training_supplement'
      ? text('补交训练视频', 'Add training evidence')
      : nextTodo.type === 'questionnaire'
        ? text('填写问卷', 'Complete questionnaire')
        : text('查看知情同意', 'Review consent'),
    description: nextTodo.description,
    href: nextTodo.href,
  } : null;
  const latestPlan = rehabPlans[0];
  const latestPlanHref = latestPlan ? `/app/rehab-plans/${encodeURIComponent(latestPlan.id)}` : '/app/rehab-plans';
  const latestCompletion = activePlanCount === 0 ? latestPlan?.completion : undefined;
  const planAtThisStage = activePlanCount === 0 || (activePlanCount === 1 && !latestPlan?.completion) ? latestPlan : undefined;
  let stage = text('暂无已发布的康复方案', 'No published rehabilitation plan yet');
  if (rehabPlansError) stage = text('方案状态暂不可用', 'Plan status unavailable');
  else if (activePlanCount > 0) stage = text('康复方案进行中', 'Rehabilitation plan in progress');
  else if (latestCompletion) stage = text('最近的康复方案已完成', 'Latest rehabilitation plan completed');
  else if (latestPlan) stage = text('医护已发布方案', 'Your care team published a plan');
  else if (loading) stage = text('正在读取方案状态…', 'Loading plan status…');
  const nextAction = taskAction ?? (!todoLoading && latestPlan ? {
    label: latestCompletion
      ? text('回看已完成方案', 'Review completed plan')
      : text('查看康复方案', 'View rehabilitation plan'),
    href: activePlanCount > 1 || (activePlanCount > 0 && latestPlan.completion)
      ? '/app/rehab-plans' : latestPlanHref,
  } : null);
  const homeReturn = { returnTo: '/app/patient/main-dashboard' };

  return (
    <Box>
      {/* 页面标题 */}
      <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: { xs: 'stretch', sm: 'center' }, flexDirection: { xs: 'column', sm: 'row' }, gap: 2, mb: 3 }}>
        <Typography variant="h5" component="h1" sx={{ fontWeight: 700 }}>
          {text('患者首页', 'Patient home')}
        </Typography>
        <Button variant="outlined" component={Link} to="/app/patient/communications" startIcon={<ChatIcon />}>
          {text('联系医护', 'Contact care team')}
        </Button>
      </Box>

      <Paper component="section" aria-label={text('我的康复进度', 'My rehabilitation status')} variant="outlined"
        sx={{ mb: 2.5, overflow: 'hidden', borderColor: theme => alpha(theme.palette.primary.main, 0.28) }}>
        <Box sx={{
          display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr)', md: 'minmax(0, 1fr) minmax(0, 1fr)' },
          gap: { xs: 1.75, md: 3 }, alignItems: 'center', px: { xs: 2, md: 3 }, py: { xs: 2, md: 2.75 },
          bgcolor: theme => alpha(theme.palette.primary.main, theme.palette.mode === 'dark' ? 0.16 : 0.055),
        }}>
          <Stack direction="row" alignItems="flex-start" spacing={1.5} minWidth={0}>
            <Avatar variant="rounded" aria-hidden sx={{
              bgcolor: theme => alpha(theme.palette[latestCompletion ? 'success' : 'primary'].main, 0.14),
              color: latestCompletion ? 'success.dark' : 'primary.main',
            }}>{latestCompletion ? <CheckCircleIcon /> : <DoctorIcon />}</Avatar>
            <Box sx={{ minWidth: 0 }}>
              <Typography component="h2" variant="h6" fontWeight={750}>{stage}</Typography>
              {planAtThisStage && <Typography variant="body2" color="text.secondary" sx={{ mt: 0.35, overflowWrap: 'anywhere' }}>
                {[planAtThisStage.content.name, latestCompletion && formatDateTime(latestCompletion.completed_at)].filter(Boolean).join(' · ')}
              </Typography>}
            </Box>
          </Stack>
          {taskAction ? <Paper variant="outlined" sx={{ p: 1.5, minWidth: 0, bgcolor: 'background.paper' }}>
            <Stack direction={{ xs: 'column', lg: 'row' }} spacing={1.25} alignItems={{ lg: 'center' }} justifyContent="space-between">
              <Box sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                <Typography variant="caption" color="primary.main" fontWeight={700}>{text('下一步由你处理', 'Your next action')}</Typography>
                <Typography variant="subtitle1" fontWeight={700}>{taskAction.title}</Typography>
                {taskAction.description && <Typography variant="body2" color="text.secondary">{taskAction.description}</Typography>}
              </Box>
              <Button variant="contained" component={Link} to={taskAction.href} state={homeReturn}
                endIcon={<ArrowForwardIcon />} sx={{ minHeight: 44, flexShrink: 0 }}>{taskAction.label}</Button>
            </Stack>
          </Paper> : nextAction && <Box sx={{ justifySelf: { md: 'end' }, width: { xs: '100%', sm: 'auto' } }}>
            <Button variant="contained" component={Link} to={nextAction.href} state={homeReturn}
              endIcon={<ArrowForwardIcon />} sx={{ minHeight: 44, width: { xs: '100%', sm: 'auto' } }}>{nextAction.label}</Button>
          </Box>}
        </Box>
        <Divider />
        <Box aria-label={text('康复常用入口', 'Rehabilitation shortcuts')} sx={{
          display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
          '& > :not(:first-of-type)': { borderLeft: '1px solid', borderColor: 'divider' },
        }}>
          {[
            { to: '/app/patient/health-records', label: text('健康档案', 'Health record'), Icon: NoteIcon },
            { to: '/app/rehab-plans', label: text('康复方案', 'Rehabilitation plans'), Icon: DoctorIcon },
            { to: '/app/patient/follow-ups', label: text('我的随访', 'My follow-ups'), Icon: ChatIcon },
          ].map(({ to, label, Icon }) => <CardActionArea key={to} component={Link} to={to} state={homeReturn}
            sx={{ display: 'flex', flexDirection: { xs: 'column', sm: 'row' }, minHeight: 52, px: 0.5, py: 1, gap: 0.5, textAlign: 'center' }}>
            <Icon fontSize="small" color="primary" aria-hidden />
            <Typography variant="body2" fontWeight={650}>{label}</Typography>
          </CardActionArea>)}
        </Box>
      </Paper>

      <Grid container spacing={3}>
        {/* 待办事项 */}
        {(todoLoading || todoError || todoSourceErrors.length > 0 || todoItems.length > 1) && <Grid item xs={12} md={6}>
          <Paper sx={{ p: 2, height: '100%' }}>
            <Typography component="h2" variant="h6" sx={{ mb: 2 }}>
              {taskAction ? text('其他待办', 'Other tasks') : text('待办事项', 'To-do items')}
            </Typography>

            {todoLoading ? (
              <PanelLoading label={text('加载中...', 'Loading…')} />
            ) : todoError ? (
              <Stack alignItems="flex-start">
                <PanelError text={text('待办事项加载失败，请稍后重试', 'To-do items failed to load. Please retry.')} />
                <Button size="small" onClick={() => setTodoReload(value => value + 1)}>{text('重试', 'Retry')}</Button>
              </Stack>
            ) : todoItems.length <= 1 ? (
              <PanelError text={text('部分待办来源暂时不可用，当前列表可能不完整。', 'Some to-do sources are temporarily unavailable, so this list may be incomplete.')} />
            ) : (
              <>
                {todoSourceErrors.length > 0 && <Typography variant="body2" color="warning.main" mb={1}>{text('部分待办来源暂时不可用，当前列表可能不完整。', 'Some to-do sources are temporarily unavailable, so this list may be incomplete.')}</Typography>}
                <List sx={{ width: '100%' }}>
                  {todoItems.slice(1, 4).map((item, index) => (
                    <React.Fragment key={item.id}>
                      <ListItem component={Link} to={item.href} state={homeReturn} sx={{ gap: 1, borderRadius: 1, color: 'inherit',
                        minHeight: 56, textDecoration: 'none', '&:hover, &:focus-visible': { bgcolor: 'action.hover' } }}>
                        <ListItemIcon sx={{ minWidth: 32, color: 'primary.main' }}>
                          {item.type === 'questionnaire' ? <NoteIcon /> : <CheckCircleIcon />}
                        </ListItemIcon>
                        <ListItemText
                          primary={item.title ?? text('未命名待办', 'Untitled task')}
                          secondary={item.description}
                          sx={{ overflowWrap: 'anywhere' }}
                        />
                        <ArrowForwardIcon fontSize="small" color="action" aria-hidden />
                      </ListItem>
                      {index < Math.min(todoItems.length - 1, 3) - 1 && <Divider component="li" />}
                    </React.Fragment>
                  ))}
                </List>

                <Box textAlign="center" mt={2}>
                  <Button
                    variant="outlined"
                    size="small"
                    component={Link}
                    to="/app/patient/todos"
                  >
                    {text(`查看全部待办 (${todoItems.length})`, `View all tasks (${todoItems.length})`)}
                  </Button>
                </Box>
              </>
            )}
          </Paper>
        </Grid>}

        {/* 已发布方案与患者本人提交的执行自述 */}
        <Grid item xs={12} md={6}>
          <Paper sx={{ p: 2, height: '100%' }}>
            <Box display="flex" justifyContent="space-between" alignItems="center" mb={2}>
              <Typography component="h2" variant="h6">
                {text('我的康复方案与执行反馈', 'My rehabilitation plans and progress')}
              </Typography>
              <Button size="small" component={Link} to="/app/rehab-plans" sx={{ flexShrink: 0 }}>{text('查看全部方案', 'View all plans')}</Button>
            </Box>

            {loading ? (
              <PanelLoading label={text('加载中...', 'Loading…')} />
            ) : rehabPlansError ? (
              <PanelError text={text('康复方案加载失败，请稍后重试', 'Rehabilitation plans failed to load. Please retry.')} />
            ) : (
              <>
                {rehabPlans.length === 0 ? <PanelEmpty text={text('暂无医护发布的康复方案', 'No care plans have been published yet')} /> : <List dense>
                  {rehabPlans.map(plan => <ListItem key={plan.id} alignItems="flex-start" divider>
                    <ListItemText primary={plan.content.name || text('康复方案', 'Rehabilitation plan')}
                      secondary={text(`发布时间：${formatDateTime(plan.published_at) ?? '未提供'}`, `Published: ${formatDateTime(plan.published_at) ?? 'Not provided'}`)} />
                    <Button size="small" component={Link} to={`/app/rehab-plans/${plan.id}`} state={homeReturn}>{text('查看方案与反馈', 'View plan and progress')}</Button>
                  </ListItem>)}
                </List>}
                <Typography component="h3" variant="subtitle2" sx={{ mt: 2 }}>{text('最近的执行自述', 'Recent self-reported progress')}</Typography>
                {feedbackError && <Typography variant="body2" color="error.main" sx={{ mt: 1 }}>{text('部分自述记录暂时无法加载，请到方案详情重试。', 'Some progress entries could not be loaded. Retry from the plan details.')}</Typography>}
                {recentFeedback.length === 0 && !feedbackError ? <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
                  {text('暂无患者自述记录。可在方案详情页提交执行情况。', 'No self-reported progress yet. Submit an update from the plan details.')}
                </Typography> : recentFeedback.length > 0 ? <List dense>{recentFeedback.map(({ plan, feedback }) => <ListItem key={`${plan.id}:${feedback.id}`} divider>
                  <ListItemText primary={`${plan.content.name || text('康复方案', 'Rehabilitation plan')} · ${feedback.execution_status === 'completed' ? text('自述已执行', 'Reported as completed') : feedback.execution_status === 'partial' ? text('自述部分执行', 'Reported as partially completed') : text('自述未执行', 'Reported as not completed')}`}
                    secondary={`${formatDateTime(feedback.performed_at) ?? text('时间未提供', 'Time not provided')}${feedback.feelings ? ` · ${feedback.feelings}` : ''}`} />
                </ListItem>)}</List> : null}
              </>
            )}
          </Paper>
        </Grid>

        {/* 医护通知 */}
        <Grid item xs={12} md={6}>
          <Paper sx={{ p: 2, height: '100%' }}>
            <Typography component="h2" variant="h6" sx={{ mb: 2 }}>
              {text('医护通知', 'Clinician notifications')}
            </Typography>

            {notificationsLoading ? (
              <Box display="flex" justifyContent="center" alignItems="center" py={4}>
                <CircularProgress size={24} sx={{ mr: 1 }} />
                <Typography variant="body2" color="text.secondary">
                  {text('加载通知中...', 'Loading notifications…')}
                </Typography>
              </Box>
            ) : notificationsError ? (
              <PanelError text={text('通知加载失败，请稍后重试。', 'Notifications failed to load. Please retry.')} />
            ) : notifications.length > 0 ? (
              <List sx={{ width: '100%' }}>
                {notifications.map((notification, index) => (
                  <React.Fragment key={notification.id}>
                    <ListItem
                      alignItems="flex-start"
                      sx={{
                        bgcolor: notification.read ? 'transparent' : 'rgba(0, 128, 255, 0.05)',
                        py: 1,
                      }}
                    >
                      <ListItemAvatar>
                        <Avatar sx={{ bgcolor: 'primary.main' }}>
                          <DoctorIcon />
                        </Avatar>
                      </ListItemAvatar>
                      <ListItemText
                        primary={
                          <Box display="flex" justifyContent="space-between" alignItems="flex-start" gap={1}>
                            <Typography variant="subtitle2" component="span" sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                              {notification.title}
                              {!notification.read && (
                                <Chip
                                  label={text('新', 'New')}
                                  size="small"
                                  color="primary"
                                  sx={{ ml: 1, height: 16, '& .MuiChip-label': { px: 0.5, py: 0 } }}
                                />
                              )}
                            </Typography>
                            <Typography variant="caption" color="text.secondary" sx={{ flexShrink: 0 }}>
                              {formatDateTime(notification.time) ?? ''}
                            </Typography>
                          </Box>
                        }
                        secondary={
                          <Typography variant="body2" color="text.secondary">
                            {notification.sender_name}
                          </Typography>
                        }
                      />
                    </ListItem>
                    {index < notifications.length - 1 && <Divider component="li" variant="inset" />}
                  </React.Fragment>
                ))}
              </List>
            ) : (
              <Box textAlign="center" py={4}>
                <Typography variant="body2" color="text.secondary">
                  {text('暂无通知', 'No notifications yet')}
                </Typography>
              </Box>
            )}

            <Box textAlign="center" mt={2}>
              <Button
                variant="outlined"
                size="small"
                component={Link}
                to="/app/patient/communications"
              >
                {text('查看全部通知', 'View all notifications')}
              </Button>
            </Box>
          </Paper>

        </Grid>

        {/* 健康状态概览 */}
        <Grid item xs={12} md={6}>
          <Paper sx={{ p: 2, height: '100%' }}>
            <Typography component="h2" variant="h6" gutterBottom>
              {text('健康状态概览', 'Health overview')}
            </Typography>
            <Grid container spacing={2}>
              {loading ? (
                <Grid item xs={12}>
                  <PanelLoading label={text('加载中...', 'Loading…')} />
                </Grid>
              ) : healthMetricsError ? (
                <Grid item xs={12}>
                  <PanelError text={text('健康指标加载失败，请稍后重试', 'Health indicators failed to load. Please retry.')} />
                </Grid>
              ) : healthMetrics.length === 0 ? (
                <Grid item xs={12}>
                  <PanelEmpty text={text('暂无健康指标数据', 'No health indicator data yet')} />
                </Grid>
              ) : (
                healthMetrics.map((metric, index) => (
                  <Grid item xs={6} key={metric.id ?? `metric-${index}`}>
                    <Card variant="outlined">
                      <CardContent sx={{ p: 2, '&:last-child': { pb: 2 } }}>
                        <Box display="flex" justifyContent="space-between">
                          <Typography variant="subtitle2">
                            {metric.name ?? metric.type ?? text('未命名指标', 'Unnamed indicator')}
                          </Typography>
                          {metric.trend && (
                            <Chip
                              label={metric.trend}
                              size="small"
                              color={metric.trend.includes('+') ? 'success' : 'primary'}
                              variant="outlined"
                            />
                          )}
                        </Box>
                        <Box display="flex" alignItems="baseline" mt={1}>
                          <Typography variant="h4" component="div" color={`${getStatusColor(metric.status ?? '')}.main`}>
                            {metric.value ?? '-'}
                          </Typography>
                          {metric.unit && (
                            <Typography variant="body2" component="span" sx={{ ml: 1 }}>
                              {metric.unit}
                            </Typography>
                          )}
                        </Box>
                        {!!metric.quality_flags?.length && (
                          <Typography variant="caption" color="warning.main">
                            {text('数据质量标记：', 'Data quality flags: ')}{metric.quality_flags.join(', ')}
                          </Typography>
                        )}
                        {formatDateTime(metric.timestamp) && (
                          <Typography variant="caption" color="text.secondary">
                            {formatDateTime(metric.timestamp)}
                          </Typography>
                        )}
                      </CardContent>
                    </Card>
                  </Grid>
                ))
              )}
            </Grid>
            <Box textAlign="right" mt={1}>
              <Button
                endIcon={<ArrowForwardIcon />}
                component={Link}
                to="/app/patient/statistics"
                size="small"
              >
                {text('查看详细数据', 'View detailed data')}
              </Button>
            </Box>
          </Paper>
        </Grid>

        {/* 已绑定设备 */}
        <Grid item xs={12}>
          <Paper sx={{ p: 2 }}>
            <Box display="flex" justifyContent="space-between" alignItems="center" mb={2}>
              <Typography component="h2" variant="h6">
                {text('已绑定设备', 'Linked devices')}
              </Typography>
              <Button
                startIcon={<DeviceIcon />}
                size="small"
                component={Link}
                to="/app/patient/devices"
              >
                {text('管理设备', 'Manage devices')}
              </Button>
            </Box>

            <Grid container spacing={2}>
              {loading ? (
                <Grid item xs={12}>
                  <PanelLoading label={text('加载中...', 'Loading…')} />
                </Grid>
              ) : devicesError ? (
                <Grid item xs={12}>
                  <PanelError text={text('设备列表加载失败，请稍后重试', 'Devices failed to load. Please retry.')} />
                </Grid>
              ) : devices.length === 0 ? (
                <Grid item xs={12}>
                  <PanelEmpty text={text('暂无绑定设备', 'No linked devices yet')} />
                </Grid>
              ) : (
                devices.map((device, index) => (
                  <Grid item xs={12} sm={4} key={device.id ?? `device-${index}`}>
                    <Card variant="outlined">
                      <CardContent sx={{ display: 'flex', alignItems: 'center', p: 2 }}>
                        <Avatar sx={{ bgcolor: getDeviceStatusColor(device.status), mr: 2 }}>
                          <DeviceIcon />
                        </Avatar>
                        <Box>
                          <Typography variant="subtitle1">
                            {device.name ?? device.device_type ?? text('未命名设备', 'Unnamed device')}
                          </Typography>
                          <Typography variant="body2" color="text.secondary">
                            {[
                              device.device_type,
                              device.status ? text(
                                `上报状态: ${{ online: '已连接', offline: '未连接', error: '异常' }[device.status] ?? device.status}`,
                                `Reported status: ${{ online: 'Connected', offline: 'Disconnected', error: 'Error' }[device.status] ?? device.status}`
                              ) : null,
                              typeof device.battery_level === 'number' ? text(`电量 ${device.battery_level}%`, `Battery ${device.battery_level}%`) : null,
                            ].filter(Boolean).join(' · ') || text('暂无状态信息', 'No status information')}
                          </Typography>
                          {formatDateTime(device.last_connected) && (
                            <Typography variant="caption" color="text.secondary">
                              {text('最近连接: ', 'Last connected: ')}{formatDateTime(device.last_connected)}
                            </Typography>
                          )}
                        </Box>
                      </CardContent>
                    </Card>
                  </Grid>
                ))
              )}
            </Grid>
          </Paper>
        </Grid>
      </Grid>
    </Box>
  );
};

export default function PatientMainDashboard() {
  const actor = useSelector((state: RootState) => state.auth.user);
  return actor ? <PatientHome key={actor.id} /> : null;
}
