import { useEffect, useState } from 'react';
import { Alert, Button, Card, CardContent, FormControlLabel, FormGroup, Stack, Switch, Typography } from '@mui/material';
import type { NotificationSettings as Preferences } from '../../services/notificationService';
import httpClient from '../../services/httpClient';
import { useInterface } from '../../interface/InterfaceProvider';

const defaults: Omit<Preferences, 'dailySummary'> = {
  enableEmail: false,
  enablePush: false,
  enableSystem: true,
  notifyOnMessage: true,
  notifyOnAppointment: true,
  notifyOnTask: true,
  notifyOnHealthAlert: true,
  notifyOnFollowUp: true,
};

const channels = [
  ['enableSystem', '站内弹窗', 'In-app pop-ups'],
  ['enablePush', '浏览器通知（页面开启时）', 'Browser notifications while RehabAssist is open'],
  ['enableEmail', '邮件通知', 'Email notifications'],
] as const;
const events = [
  ['notifyOnMessage', '新消息', 'New messages'],
  ['notifyOnAppointment', '预约', 'Appointments'],
  ['notifyOnTask', '任务', 'Tasks'],
  ['notifyOnHealthAlert', '健康预警', 'Health alerts'],
  ['notifyOnFollowUp', '随访提醒', 'Follow-up reminders'],
] as const;

export default function NotificationSettings() {
  const { text } = useInterface();
  const [settings, setSettings] = useState(defaults);
  const [result, setResult] = useState<'load-error' | 'save-error' | 'saved' | 'permission'>();
  const [ready, setReady] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    httpClient.get('/notifications/settings', { signal: controller.signal }).then(({ data }) => {
      if (!controller.signal.aborted) {
        setSettings({ ...defaults, ...data });
        setReady(true);
      }
    }).catch(() => { if (!controller.signal.aborted) setResult('load-error'); });
    return () => controller.abort();
  }, []);

  const save = async () => {
    if (!ready || saving) return;
    setSaving(true);
    setResult(undefined);
    try {
      let browserPermission = true;
      if (settings.enablePush) {
        browserPermission = 'Notification' in window && await Notification.requestPermission() === 'granted';
      }
      const next = { ...settings, enablePush: settings.enablePush && browserPermission };
      await httpClient.put('/notifications/settings', next);
      setSettings(next);
      setResult(browserPermission ? 'saved' : 'permission');
    } catch {
      setResult('save-error');
    } finally {
      setSaving(false);
    }
  };

  const group = (items: typeof channels | typeof events) => items.map(([key, zh, en]) =>
    <FormControlLabel key={key} label={text(zh, en)}
      control={<Switch checked={settings[key]} disabled={!ready || saving}
        onChange={event => setSettings(current => ({ ...current, [key]: event.target.checked }))} />} />);

  const feedback = {
    'load-error': text('读取通知偏好失败，请重新打开页面后重试。', 'Could not load notifications. Reopen this page and try again.'),
    'save-error': text('通知偏好保存失败，请重试。', 'Could not save notification preferences. Try again.'),
    'saved': text('通知偏好已保存。', 'Notification preferences saved.'),
    'permission': text('其他偏好已保存。浏览器未授权通知，浏览器通知仍关闭。', 'Preferences saved. Browser notifications stay off until permission is granted.'),
  };

  return <Card><CardContent><Stack spacing={2}>
    <Typography variant="h6">{text('通知设置', 'Notification settings')}</Typography>
    <Alert severity="info">{text('通知中心保留全部记录。以下开关控制哪些事件通过所选方式提醒。邮件需要管理员已配置发信账号。',
      'Your inbox keeps all notifications. Choose which events alert you through the channels below. Email requires a configured mail account.')}</Alert>
    {result && <Alert severity={result === 'saved' ? 'success' : result === 'permission' ? 'warning' : 'error'}>{feedback[result]}</Alert>}
    <FormGroup>
      <Typography variant="subtitle1">{text('提醒方式', 'Delivery channels')}</Typography>
      {group(channels)}
    </FormGroup>
    <FormGroup>
      <Typography variant="subtitle1">{text('提醒类型', 'Event types')}</Typography>
      {group(events)}
    </FormGroup>
    <Button variant="contained" onClick={save} disabled={!ready || saving} sx={{ alignSelf: 'flex-start' }}>
      {text('保存设置', 'Save settings')}
    </Button>
  </Stack></CardContent></Card>;
}
