import { useInterface } from '../interface/InterfaceProvider';
import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Box, Typography, Container, Alert, Button, Stack } from '@mui/material';
import { useSelector } from 'react-redux';
import { useNavigate, useSearchParams } from 'react-router-dom';
import type { RootState } from '../store';
import NotificationCenter from '../components/Patient/NotificationCenter';
import { Notification, notificationApi } from '../services/notificationService';
import { notificationTarget } from '../utils/notificationTarget';

const PAGE_SIZE = 20;
const notifyChanged = () => window.dispatchEvent(new Event('notifications:changed'));

/**
 * 通知页面
 * 集成NotificationCenter组件，提供通知数据和操作
 */
const NotificationsPage: React.FC = () => {
  const actor = useSelector((state: RootState) => state.auth.user);
  return <NotificationWorkspace key={`${actor?.id}:${actor?.role}`} role={actor?.role} />;
};

const NotificationWorkspace: React.FC<{ role?: string }> = ({ role }) => {
  const { label: uiLabel } = useInterface();
  const navigate = useNavigate();
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [operationError, setOperationError] = useState<string | null>(null);
  const [search, setSearch] = useSearchParams();
  const requested = Number(search.get('page'));
  const page = Number.isSafeInteger(requested) && requested > 0 && requested <= 50000 ? requested - 1 : 0;
  const setPage = useCallback((index: number) => setSearch(previous => {
    const next = new URLSearchParams(previous);
    if (index) next.set('page', String(index + 1));
    else next.delete('page');
    return next;
  }, { replace: true }), [setSearch]);
  const [hasNext, setHasNext] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const request = useRef(0);
  const lastPopulatedPage = useRef(0);

  // 获取通知列表
  const fetchNotifications = useCallback(async () => {
    const current = ++request.current;
    setLoading(true);
    setHasNext(false);
    setError(null);
    
    try {
      const data = await notificationApi.getNotifications({ skip: page * PAGE_SIZE, limit: PAGE_SIZE + 1 });
      if (request.current !== current) return;
      if (!Array.isArray(data)) throw new Error('Invalid notifications');
      if (!data.length && page) {
        setPage(lastPopulatedPage.current === page ? page - 1 : 0);
        return;
      }
      lastPopulatedPage.current = page;
      setNotifications(data.slice(0, PAGE_SIZE));
      setHasNext(data.length > PAGE_SIZE);
    } catch (error) {
      console.error('获取通知列表失败:', error);
      if (request.current === current) { setError('获取通知列表失败，请稍后重试'); setNotifications([]); }
    } finally {
      if (request.current === current) setLoading(false);
    }
  }, [page, setPage]);

  // 标记通知为已读
  const handleMarkAsRead = async (notificationId: string) => {
    try {
      setOperationError(null);
      await notificationApi.markAsRead(notificationId);
      setNotifications(prevNotifications =>
        prevNotifications.map(notification =>
          notification.id === notificationId
            ? { ...notification, read: true }
            : notification
        )
      );
      notifyChanged();
    } catch (error) {
      console.error('标记通知已读失败:', error);
      setOperationError('标记通知已读失败，请重试。');
      throw error;
    }
  };

  // 标记所有通知为已读
  const handleMarkAllAsRead = async () => {
    try {
      setOperationError(null);
      await notificationApi.markAllAsRead();
      setNotifications(prevNotifications =>
        prevNotifications.map(notification => ({ ...notification, read: true }))
      );
      notifyChanged();
    } catch (error) {
      console.error('标记所有通知已读失败:', error);
      setOperationError('全部标记为已读失败，请重试。');
      throw error;
    }
  };

  const remove = async (id?: string) => {
    if (loading || deleting) return;
    setDeleting(true);
    setOperationError(null);
    try {
      if (id) await notificationApi.deleteNotification(id);
      else await notificationApi.clearAllNotifications();
      notifyChanged();
      if (!id && page) setPage(0);
      else await fetchNotifications();
    } catch (error) {
      setOperationError(id ? '删除通知失败，请重试。' : '清空通知失败，请重试。');
      throw error;
    } finally {
      setDeleting(false);
    }
  };

  // 初始加载通知
  useEffect(() => {
    fetchNotifications();
    return () => { request.current += 1; };
  }, [fetchNotifications]);

  const openNotification = (notification: Notification) => {
    const target = notificationTarget(notification, role);
    if (target) navigate(target);
    else if (notification.notification_type === 'followup') setOperationError('此提醒没有可打开的随访，请联系负责的医护人员。');
  };

  return (
    <Container maxWidth="md" disableGutters>
        {error && (
          <Alert severity="error" sx={{ mb: 2 }} action={<Button onClick={fetchNotifications}>{uiLabel("重试")}</Button>}>
            {error}
          </Alert>
        )}
        {operationError && <Alert severity="error" sx={{ mb: 2 }}>{operationError}</Alert>}
        
        <Box sx={{ mt: 3 }}>
          <NotificationCenter
            notifications={notifications}
            loading={loading || deleting}
            onMarkAsRead={handleMarkAsRead}
            onMarkAllAsRead={handleMarkAllAsRead}
            onDeleteNotification={remove}
            onClearAll={() => remove()}
            onRefresh={fetchNotifications}
            onSettingsClick={() => navigate('/app/settings')}
            onNotificationClick={openNotification}
          />
        </Box>
        {(notifications.length > 0 || page > 0 || hasNext) && <Stack direction="row" useFlexGap flexWrap="wrap" spacing={1} justifyContent="flex-end" alignItems="center" sx={{ mt: 2 }}>
          <Button disabled={loading || deleting || page === 0} onClick={() => setPage(page - 1)}>{uiLabel("上一页")}</Button>
          <Typography variant="body2">第 {page + 1} 页</Typography>
          <Button disabled={loading || deleting || !hasNext} onClick={() => setPage(page + 1)}>{uiLabel("下一页")}</Button>
        </Stack>}
    </Container>
  );
};

export default NotificationsPage;
