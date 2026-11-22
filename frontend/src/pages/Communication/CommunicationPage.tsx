import React from 'react';
import { formatAppDate } from '../../utils/dateTime';
import { useSelector } from 'react-redux';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { apiErrorMessage } from '../../services/patientErrors';
import {
  Box,
  Typography,
  Paper,
  Grid,
  List,
  ListItem,
  ListItemText,
  ListItemAvatar,
  ListItemSecondaryAction,
  Avatar,
  TextField,
  Button,
  Divider,
  CircularProgress,
  Alert,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Chip,
  IconButton,
} from '@mui/material';
import SendIcon from '@mui/icons-material/Send';
import PersonIcon from '@mui/icons-material/Person';
import LocalHospitalIcon from '@mui/icons-material/LocalHospital';
import RefreshIcon from '@mui/icons-material/Refresh';
import ChatBubbleOutlineIcon from '@mui/icons-material/ChatBubbleOutline';
import AddIcon from '@mui/icons-material/Add';
import ImageIcon from '@mui/icons-material/Image';
import AttachFileIcon from '@mui/icons-material/AttachFile';
import CloseIcon from '@mui/icons-material/Close';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import { useInterface } from '../../interface/InterfaceProvider';
import type { RootState } from '../../store';
import { chatApi, isImageAttachment, attachmentUrl, formatAttachmentSize } from '../../services/chatService';
import type { ConversationDto, MessageDto, AttachmentDto } from '../../services/chatService';
import {
  ChatWsClient,
  applyChatReadReceipt,
  ChatWsSendError,
  generateClientMessageId,
  type ChatWsStatus,
  type ChatWsStatusInfo,
  type PendingChatMessage,
  type WsChatMessage,
} from '../../services/chatWsService';

const CONVERSATIONS_PAGE_SIZE = 50;
const MESSAGES_PAGE_SIZE = 30;
// 实时通道：/ws/chat/{id}（协议确认见 services/chatWsService.ts 文件头）。
// 发送与接收对方消息走 WS；会话列表/未读/已读仍走 REST。
// 降级策略：WS 断连或非成员 4403 时，消息轮询恢复 15s 兜底并明示「轮询模式」；
// WS 在线时消息轮询放缓到 60s 仅作漂移修正。会话列表轮询恒为 30s（REST）。
const CONVERSATIONS_POLL_MS = 30_000;
const MESSAGES_POLL_WS_MS = 60_000;
const MESSAGES_POLL_FALLBACK_MS = 15_000;
// 附件限制（与后端 communication_service 对齐）：图片 ≤5MB、文件 ≤10MB
const MAX_IMAGE_ATTACHMENT_BYTES = 5 * 1024 * 1024;
const MAX_FILE_ATTACHMENT_BYTES = 10 * 1024 * 1024;

const formatTime = (iso?: string) => formatAppDate(iso, 'localeShort');

type CommunicationView = 'medical-staff' | 'patient';

const viewContent = {
  'medical-staff': {
    title: '患者沟通',
    createLabel: '新建会话',
    emptyText: '暂无会话，点击「新建会话」开始沟通',
    participantHint: '输入患者端的用户ID发起会话（会话对方为患者）。',
    missingParticipant: '该用户ID不存在，请确认对方已注册',
    ParticipantIcon: PersonIcon,
    roleLabel: (role?: string) => role === 'patient' ? '患者' : role || '',
  },
  patient: {
    title: '医生沟通',
    createLabel: '联系医生/健康管理师',
    emptyText: '暂无会话，点击「联系医生/健康管理师」选择已授权联系人',
    participantHint: '请选择已授权联系人。',
    missingParticipant: '当前联系人不可用，请刷新已授权联系人后重试。',
    ParticipantIcon: LocalHospitalIcon,
    roleLabel: (role?: string) => role === 'doctor' ? '医生' : role === 'health_manager' ? '健康管理师' : role || '',
  },
};

const CommunicationPage: React.FC<{ view: CommunicationView }> = ({ view }) => {
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const { text } = useInterface();
  const content = viewContent[view];
  const { ParticipantIcon } = content;
  const currentUser = useSelector((state: RootState) => state.auth.user);

  const [conversations, setConversations] = React.useState<ConversationDto[]>([]);
  const [conversationsLoading, setConversationsLoading] = React.useState(true);
  const [conversationsError, setConversationsError] = React.useState<string | null>(null);

  const [unreadTotal, setUnreadTotal] = React.useState(0);

  const [activeId, setActiveId] = React.useState<string | null>(null);
  const [messages, setMessages] = React.useState<MessageDto[]>([]);
  const [messagesLoading, setMessagesLoading] = React.useState(false);
  const [messagesError, setMessagesError] = React.useState<string | null>(null);
  const [loadingMore, setLoadingMore] = React.useState(false);
  const [sending, setSending] = React.useState(false);

  const [newMessage, setNewMessage] = React.useState('');
  // 附件（T76）：先传后引——选中文件即上传，发送时随消息引用
  const [pendingAttachments, setPendingAttachments] = React.useState<AttachmentDto[]>([]);
  const [uploadingAttachment, setUploadingAttachment] = React.useState(false);
  const [uploadError, setUploadError] = React.useState<string | null>(null);
  const imageInputRef = React.useRef<HTMLInputElement | null>(null);
  const fileInputRef = React.useRef<HTMLInputElement | null>(null);
  const [createOpen, setCreateOpen] = React.useState(false);
  const [participantInput, setParticipantInput] = React.useState('');
  const [creating, setCreating] = React.useState(false);
  const [createError, setCreateError] = React.useState<string | null>(null);

  // WS 实时通道状态与乐观消息
  const [wsStatus, setWsStatus] = React.useState<ChatWsStatus>('idle');
  const [wsInfo, setWsInfo] = React.useState<ChatWsStatusInfo>({});
  const [pendingMessages, setPendingMessages] = React.useState<PendingChatMessage[]>([]);
  const [sendError, setSendError] = React.useState<string | null>(null);

  const activeIdRef = React.useRef<string | null>(null);
  const openedDeepLinkRef = React.useRef<string | null>(null);
  const openRevision = React.useRef(0);
  activeIdRef.current = activeId;
  React.useEffect(() => () => { openRevision.current += 1; }, [currentUser?.id]);

  // 以服务端消息 upsert：按 id 替换（广播与轮询重复/已读状态刷新），否则追加；
  // 并按 client_message_id 清掉对应的乐观占位（去重：挂起队列比对）
  const upsertMessage = React.useCallback((message: WsChatMessage) => {
    setMessages((prev) => {
      if (message.conversation_id && message.conversation_id !== activeIdRef.current) {
        return prev;
      }
      const idx = prev.findIndex((m) => m.id === message.id);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = message;
        return next;
      }
      return [...prev, message];
    });
    if (message.client_message_id) {
      const clientMessageId = message.client_message_id;
      setPendingMessages((prev) => prev.filter((p) => p.clientMessageId !== clientMessageId));
    }
  }, []);

  const markPendingFailed = React.useCallback((clientMessageId: string) => {
    setPendingMessages((prev) =>
      prev.map((p) =>
        p.clientMessageId === clientMessageId ? { ...p, status: 'failed' as const } : p
      )
    );
  }, []);

  const loadConversations = React.useCallback(async (silent = false) => {
    if (!silent) setConversationsLoading(true);
    try {
      const data = await chatApi.getConversations({ limit: CONVERSATIONS_PAGE_SIZE });
      setConversations(data);
      setConversationsError(null);
    } catch (error: any) {
      setConversationsError(error?.response?.data?.detail || text('加载会话列表失败', 'Could not load conversations.'));
    } finally {
      setConversationsLoading(false);
    }
  }, []);

  const loadUnreadTotal = React.useCallback(async () => {
    try {
      const data = await chatApi.getUnreadCount();
      setUnreadTotal(data.count);
    } catch {
      // 未读总数拉取失败不阻塞主流程，等待下一轮刷新
    }
  }, []);

  // 广播到达时合并刷新会话列表/未读数（REST，去抖避免消息突发时打爆接口）
  const conversationsRefreshTimerRef = React.useRef<number | null>(null);
  const scheduleConversationsRefresh = React.useCallback(() => {
    if (conversationsRefreshTimerRef.current !== null) return;
    conversationsRefreshTimerRef.current = window.setTimeout(() => {
      conversationsRefreshTimerRef.current = null;
      loadConversations(true);
      loadUnreadTotal();
    }, 800);
  }, [loadConversations, loadUnreadTotal]);

  // WS 接通（含断线重连成功）后用 REST 回补断连窗口内可能漏掉的消息
  const backfillAfterReconnect = React.useCallback(async () => {
    const conversationId = activeIdRef.current;
    if (!conversationId) return;
    try {
      const data = await chatApi.getMessages(conversationId, MESSAGES_PAGE_SIZE);
      if (activeIdRef.current === conversationId) {
        setMessages(data);
      }
    } catch {
      // 回补失败由消息轮询兜底
    }
    loadConversations(true);
  }, [loadConversations]);

  const wsClientRef = React.useRef<ChatWsClient | null>(null);
  const onServerMessageRef = React.useRef<(message: WsChatMessage) => void>(() => {});
  onServerMessageRef.current = (message) => {
    const currentId = activeIdRef.current;
    if (currentId && message.conversation_id === currentId) {
      upsertMessage(message);
      if (currentUser && message.sender_id !== currentUser.id) {
        // 查看会话期间收到对方消息：通过 REST 标读，后端落库后向双方广播回执
        chatApi.markConversationAsRead(currentId).catch(() => {});
      }
    }
    scheduleConversationsRefresh();
  };
  const onStatusChangeRef = React.useRef<(status: ChatWsStatus, info: ChatWsStatusInfo) => void>(
    () => {}
  );
  onStatusChangeRef.current = (status, info) => {
    setWsStatus(status);
    setWsInfo(info);
    if (status === 'connected') {
      backfillAfterReconnect();
    }
  };

  // WS 客户端生命周期：随登录态创建/销毁，连接目标随当前会话切换
  React.useEffect(() => {
    if (!currentUser) return;
    const client = new ChatWsClient({
      onReadReceipt: (receipt) => {
        setMessages((previous) => applyChatReadReceipt(
          previous, receipt, activeIdRef.current, currentUser.id,
        ));
        scheduleConversationsRefresh();
      },
      onBroadcastMessage: (message) => onServerMessageRef.current(message),
      onAck: (message) => onServerMessageRef.current(message),
      onStatusChange: (status, info) => onStatusChangeRef.current(status, info),
    });
    wsClientRef.current = client;
    return () => {
      client.disconnect();
      wsClientRef.current = null;
    };
  }, [currentUser]);

  React.useEffect(() => {
    const client = wsClientRef.current;
    if (!client) return;
    if (!activeId) {
      client.disconnect();
      return;
    }
    client.connect(activeId);
  }, [activeId, currentUser]);

  // 打开会话：拉取最新一页消息（后端会把收到的消息自动置为已读），再显式标记整段已读
  const openConversation = React.useCallback(async (conversationId: string) => {
    const revision = ++openRevision.current;
    setActiveId(conversationId);
    setMessages([]);
    setMessagesError(null);
    setMessagesLoading(true);
    // 切换会话丢弃未发送的附件引用（附件归属按会话校验，跨会话不可复用）
    setPendingAttachments([]);
    setUploadError(null);
    try {
      const data = await chatApi.getMessages(conversationId, MESSAGES_PAGE_SIZE);
      if (revision !== openRevision.current) return;
      setMessages(data);
      try {
        await chatApi.markConversationAsRead(conversationId);
      } catch {
        // 已读标记失败不阻塞消息展示，未读数会在下轮刷新修正
      }
      if (revision === openRevision.current) await Promise.all([loadConversations(true), loadUnreadTotal()]);
    } catch (error) {
      if (revision === openRevision.current) setMessagesError(apiErrorMessage(error, text('加载消息失败', 'Could not load messages.')));
    } finally {
      if (revision === openRevision.current) setMessagesLoading(false);
    }
  }, [loadConversations, loadUnreadTotal]);

  // 初始加载 + REST 轮询（会话列表/未读数恒走 REST，30s 兜底刷新）
  React.useEffect(() => {
    if (!currentUser) return;
    loadConversations();
    loadUnreadTotal();
    const timer = window.setInterval(() => {
      loadConversations(true);
      loadUnreadTotal();
    }, CONVERSATIONS_POLL_MS);
    return () => window.clearInterval(timer);
  }, [currentUser, loadConversations, loadUnreadTotal]);

  // Assistant handoff opens the existing authorized conversation directly.
  // The query is consumed after the inbox has loaded; no assistant transcript
  // or message content is passed through this navigation.
  const requestedConversationId = searchParams.get('conversation');
  React.useEffect(() => {
    if (!requestedConversationId) {
      openedDeepLinkRef.current = null;
      return;
    }
    if (!currentUser || conversationsLoading || openedDeepLinkRef.current === requestedConversationId) return;
    openedDeepLinkRef.current = requestedConversationId;
    if (/^[a-f\d]{24}$/i.test(requestedConversationId)) void openConversation(requestedConversationId);
    setSearchParams((previous) => {
      const next = new URLSearchParams(previous);
      next.delete('conversation');
      return next;
    }, { replace: true });
  }, [requestedConversationId, currentUser, conversationsLoading, openConversation, setSearchParams]);

  // 当前会话消息轮询：WS 在线时 60s 仅作漂移修正；断连/降级时恢复 15s 兜底
  React.useEffect(() => {
    if (!activeId) return;
    const interval = wsStatus === 'connected' ? MESSAGES_POLL_WS_MS : MESSAGES_POLL_FALLBACK_MS;
    const timer = window.setInterval(async () => {
      try {
        const data = await chatApi.getMessages(activeId, MESSAGES_PAGE_SIZE);
        if (activeIdRef.current === activeId) {
          setMessages(data);
        }
      } catch {
        // 轮询失败静默等待下一轮
      }
    }, interval);
    return () => window.clearInterval(timer);
  }, [activeId, wsStatus]);

  const handleLoadEarlier = async () => {
    if (!activeId || messages.length === 0 || loadingMore) return;
    setLoadingMore(true);
    try {
      const earlier = await chatApi.getMessages(activeId, MESSAGES_PAGE_SIZE, messages[0].id);
      const existingIds = new Set(messages.map((m) => m.id));
      setMessages([...earlier.filter((m) => !existingIds.has(m.id)), ...messages]);
    } catch (error: any) {
      setMessagesError(error?.response?.data?.detail || text('加载更早消息失败', 'Could not load earlier messages.'));
    } finally {
      setLoadingMore(false);
    }
  };

  // 附件上传（T76）：选中即上传（先传后引），成功后加入待发送引用列表
  const handleAttachmentSelected = async (kind: 'image' | 'file') => {
    const input = kind === 'image' ? imageInputRef.current : fileInputRef.current;
    const file = input?.files?.[0];
    if (input) input.value = '';
    if (!file || !activeId || uploadingAttachment) return;
    const limit = kind === 'image' ? MAX_IMAGE_ATTACHMENT_BYTES : MAX_FILE_ATTACHMENT_BYTES;
    if (file.size > limit) {
      setUploadError(kind === 'image' ? text('图片不能超过 5MB', 'Images must be 5 MB or smaller.') : text('文件不能超过 10MB', 'Files must be 10 MB or smaller.'));
      return;
    }
    setUploadingAttachment(true);
    setUploadError(null);
    try {
      const saved = await chatApi.uploadAttachment(activeId, file);
      setPendingAttachments((prev) => [...prev, saved]);
    } catch (error: any) {
      setUploadError(error?.response?.data?.detail || error?.message || text('上传附件失败', 'Attachment upload failed.'));
    } finally {
      setUploadingAttachment(false);
    }
  };

  const removePendingAttachment = (attachmentId: string) => {
    setPendingAttachments((prev) => prev.filter((a) => a.id !== attachmentId));
  };

  const handleSendMessage = async () => {
    const content = newMessage.trim();
    const hasAttachments = pendingAttachments.length > 0;
    if ((!content && !hasAttachments) || !activeId || sending || uploadingAttachment) return;
    const client = wsClientRef.current;
    // 仅发附件时以类型占位文本落库（后端 content 必填）
    const payloadContent = content
      || (hasAttachments && isImageAttachment(pendingAttachments[0]) ? '[图片]' : '[附件]');

    if (client && client.isConnected() && !hasAttachments) {
      // WS 路径：乐观占位 → ack/广播后以服务端落库消息替换；失败保留占位供重试。
      // 发送守卫（sending）保证同一时刻至多一条在途消息，错误帧可无歧义映射。
      // 附件不走 WS（协议未扩展）：带附件一律降级到下方 REST 路径。
      const clientMessageId = generateClientMessageId();
      setPendingMessages((prev) => [...prev, { clientMessageId, content, status: 'pending' }]);
      setNewMessage('');
      setSendError(null);
      setSending(true);
      try {
        const saved = await client.send(content, clientMessageId);
        upsertMessage(saved);
      } catch (error: any) {
        markPendingFailed(clientMessageId);
        setSendError(
          error instanceof ChatWsSendError && error.errorCode === 'MESSAGE_PERSIST_FAILED'
            ? text('消息落库失败，请重试', 'Message could not be saved. Retry.')
            : text('发送失败，请重试', 'Message failed to send. Retry.')
        );
      } finally {
        setSending(false);
      }
      return;
    }

    // REST 兜底发送（WS 未连接降级/重连期间，或带附件时），同步等待结果
    setSending(true);
    try {
      const saved = await chatApi.sendMessage(
        activeId, payloadContent, hasAttachments ? pendingAttachments : undefined
      );
      setMessages((prev) => [...prev, saved]);
      setNewMessage('');
      setPendingAttachments([]);
      loadConversations(true);
    } catch (error: any) {
      setSendError(error?.response?.data?.detail || error?.message || text('发送失败，请重试', 'Message failed to send. Retry.'));
    } finally {
      setSending(false);
    }
  };

  const handleRetryPending = async (pending: PendingChatMessage) => {
    if (sending) return;
    const client = wsClientRef.current;
    if (!client || !client.isConnected() || !activeId) {
      // 降级期重试：改走 REST，成功后移除占位
      setSending(true);
      try {
        const saved = await chatApi.sendMessage(activeId!, pending.content);
        setMessages((prev) => [...prev, saved]);
        setPendingMessages((prev) =>
          prev.filter((p) => p.clientMessageId !== pending.clientMessageId)
        );
        setSendError(null);
        loadConversations(true);
      } catch (error: any) {
        setSendError(error?.response?.data?.detail || error?.message || text('发送失败，请重试', 'Message failed to send. Retry.'));
      } finally {
        setSending(false);
      }
      return;
    }
    setSendError(null);
    setPendingMessages((prev) =>
      prev.map((p) =>
        p.clientMessageId === pending.clientMessageId ? { ...p, status: 'pending' as const } : p
      )
    );
    setSending(true);
    try {
      // 复用同一 client_message_id：服务端幂等，若首投已落库则直接返回既有消息
      const saved = await client.send(pending.content, pending.clientMessageId);
      upsertMessage(saved);
    } catch {
      markPendingFailed(pending.clientMessageId);
    } finally {
      setSending(false);
    }
  };

  const handleCreateConversation = async () => {
    const participantId = participantInput.trim();
    if (!participantId || creating) return;
    setCreating(true);
    setCreateError(null);
    try {
      // participant_id 是对方的用户ID；后端按参与者校验读写权限
      const { id } = await chatApi.createConversation(participantId);
      setCreateOpen(false);
      setParticipantInput('');
      await loadConversations(true);
      await openConversation(id);
    } catch (error: any) {
      const detail = error?.response?.data?.detail;
      setCreateError(
        detail === '指定的参与者不存在'
          ? text(content.missingParticipant, view === 'patient' ? 'This contact is unavailable. Refresh authorized contacts and try again.' : 'That user ID does not exist. Confirm the person is registered.')
          : detail || text('创建会话失败', 'Could not create the conversation.')
      );
    } finally {
      setCreating(false);
    }
  };

  if (!currentUser) {
    return (
      <Box>
        <Typography variant="h5" component="h1" gutterBottom>
          {text(content.title, view === 'patient' ? 'Doctor messages' : 'Patient messages')}
        </Typography>
        <Alert severity="warning">{text('请先登录后再使用沟通功能。', 'Sign in to use messaging.')}</Alert>
      </Box>
    );
  }

  const activeConversation = conversations.find((c) => c.id === activeId) || null;

  const renderWsStatusChip = () => {
    if (!activeId) return null;
    if (wsStatus === 'connected') {
      return <Chip size="small" color="success" variant="outlined" label={text('实时连接', 'Live')} />;
    }
    if (wsStatus === 'connecting') {
      return <Chip size="small" variant="outlined" label={text('连接中…', 'Connecting…')} />;
    }
    if (wsStatus === 'reconnecting') {
      return <Chip size="small" color="warning" variant="outlined" label={text('实时连接中断，重连中…', 'Live connection lost; reconnecting…')} />;
    }
    if (wsStatus === 'degraded') {
      return <Chip size="small" color="warning" variant="outlined" label={text('轮询模式', 'Polling mode')} />;
    }
    return null;
  };

  const wsDegradedText =
    wsInfo.reason === 'forbidden'
      ? text('无法接入实时通道：你不是该会话成员或会话不存在，已切换为轮询刷新。', 'Live messaging is unavailable because you are not a member or the conversation does not exist. Switched to polling.')
      : wsInfo.reason === 'auth'
        ? text('实时通道登录校验未通过，已切换为轮询刷新；如长时间不恢复请重新登录。', 'Live connection authentication failed. Switched to polling; sign in again if it does not recover.')
        : text('实时通道暂不可用，已切换为轮询刷新。', 'Live messaging is temporarily unavailable. Switched to polling.');

  const renderConversationItem = (conv: ConversationDto) => {
    const other = conv.other_user;
    const isActive = conv.id === activeId;
    return (
      <React.Fragment key={conv.id}>
        <ListItem button onClick={() => openConversation(conv.id)} selected={isActive}>
          <ListItemAvatar>
            <Avatar>
              <ParticipantIcon />
            </Avatar>
          </ListItemAvatar>
          <ListItemText
            primary={
              <Box component="span" sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                <Typography component="span" variant="body1" noWrap>
                  {other?.name || text('未知用户', 'Unknown user')}
                </Typography>
                {content.roleLabel(other?.role) && (
                  <Chip
                    component="span"
                    size="small"
                    label={other?.role === 'patient' ? text('患者', 'Patient') : other?.role === 'doctor' ? text('医生', 'Doctor') : other?.role === 'health_manager' ? text('健康管理师', 'Care manager') : content.roleLabel(other?.role)}
                    variant="outlined"
                  />
                )}
              </Box>
            }
            secondary={conv.last_message_preview || text('暂无消息', 'No messages yet')}
          />
          {conv.unread_count > 0 && (
            <ListItemSecondaryAction>
              <Chip color="primary" size="small" label={conv.unread_count} />
            </ListItemSecondaryAction>
          )}
        </ListItem>
        <Divider />
      </React.Fragment>
    );
  };

  return (
    <Box>
      <Box sx={{ display: 'flex', alignItems: { xs: 'stretch', sm: 'center' }, justifyContent: 'space-between', mb: 2, gap: 1, flexDirection: { xs: 'column', sm: 'row' } }}>
        <Typography variant="h5" component="h1">
          {text(content.title, view === 'patient' ? 'Doctor messages' : 'Patient messages')}
          {unreadTotal > 0 && (
            <Chip color="primary" size="small" label={text(`未读 ${unreadTotal}`, `${unreadTotal} unread`)} sx={{ ml: 1 }} />
          )}
        </Typography>
        <Box>
          <Button startIcon={<AddIcon />} onClick={() => view === 'patient' ? navigate('/app/patient/contact-doctor') : setCreateOpen(true)} sx={{ mr: 1 }}>
            {text(content.createLabel, view === 'patient' ? 'Contact a doctor or health manager' : 'New conversation')}
          </Button>
          <Button startIcon={<RefreshIcon />} onClick={() => { loadConversations(); loadUnreadTotal(); }}>
            {text('刷新', 'Refresh')}
          </Button>
        </Box>
      </Box>

      <Grid container spacing={3}>
        <Grid item xs={12} md={4} sx={{ display: { xs: activeId ? 'none' : 'block', md: 'block' }, minWidth: 0 }}>
          <Paper sx={{ height: '70vh', overflow: 'auto' }}>
            {conversationsLoading ? (
              <Box sx={{ display: 'flex', justifyContent: 'center', py: 6 }}>
                <CircularProgress />
              </Box>
            ) : conversationsError ? (
              <Alert
                severity="error"
                sx={{ m: 2 }}
                action={
                  <Button color="inherit" size="small" onClick={() => loadConversations()}>
                    {text('重试', 'Retry')}
                  </Button>
                }
              >
                {conversationsError}
              </Alert>
            ) : conversations.length === 0 ? (
              <Box sx={{ textAlign: 'center', py: 6, px: 2 }}>
                <ChatBubbleOutlineIcon sx={{ fontSize: 48, color: 'text.disabled', mb: 1 }} />
            <Typography color="text.secondary">{text(content.emptyText, view === 'patient' ? 'No conversations yet. Contact an authorized clinician to get started.' : 'No conversations yet. Create a conversation to get started.')}</Typography>
              </Box>
            ) : (
              <List>{conversations.map(renderConversationItem)}</List>
            )}
          </Paper>
        </Grid>

        <Grid item xs={12} md={8} sx={{ display: { xs: activeId ? 'block' : 'none', md: 'block' }, minWidth: 0 }}>
          <Paper sx={{ height: { xs: 'calc(100dvh - 190px)', sm: '70vh' }, minHeight: { xs: 360, sm: 480 }, display: 'flex', flexDirection: 'column' }}>
            {!activeId ? (
              <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%' }}>
                <Typography color="text.secondary">{text('从左侧选择一个会话开始沟通', 'Select a conversation to start chatting')}</Typography>
              </Box>
            ) : (
              <>
                <Box
                  sx={{
                    p: { xs: 1, sm: 2 },
                    borderBottom: '1px solid',
                    borderColor: 'divider',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                  }}
                >
                  <Box sx={{ display: 'flex', alignItems: 'center', minWidth: 0, gap: 0.5 }}>
                  <IconButton aria-label={text('返回会话列表', 'Back to conversations')} onClick={() => { setActiveId(null); setMessages([]); }} sx={{ display: { xs: 'inline-flex', md: 'none' } }}>
                    <ArrowBackIcon />
                  </IconButton>
                  <Typography variant="h6" noWrap>
                    {text(`与 ${activeConversation?.other_user?.name || '未知用户'} 的对话`, `Chat with ${activeConversation?.other_user?.name || 'Unknown user'}`)}
                  </Typography>
                  </Box>
                  {renderWsStatusChip()}
                </Box>

                {wsStatus === 'degraded' && (
                  <Alert severity="warning" sx={{ m: 2, mb: 0 }}>
                    {wsDegradedText}
                  </Alert>
                )}

                <Box sx={{ p: 2, flexGrow: 1, overflow: 'auto' }}>
                  {messagesLoading ? (
                    <Box sx={{ display: 'flex', justifyContent: 'center', py: 6 }}>
                      <CircularProgress />
                    </Box>
                  ) : messagesError ? (
                    <Alert
                      severity="error"
                      action={
                        <Box sx={{ display: 'flex', gap: 0.5 }}>
                          <Button color="inherit" size="small" onClick={() => activeId && openConversation(activeId)}>
                            {text('重试', 'Retry')}
                          </Button>
                          {view === 'patient' && (
                            <Button color="inherit" size="small" component={Link} to="/app/patient/contact-doctor">
                              {text('重新选择联系人', 'Choose another contact')}
                            </Button>
                          )}
                        </Box>
                      }
                    >
                      {messagesError}
                    </Alert>
                  ) : messages.length === 0 ? (
                    <Typography color="text.secondary" align="center" sx={{ py: 6 }}>
                    {text('暂无消息记录，发送一条消息开始对话吧', 'No messages yet. Send one to start the conversation.')}
                    </Typography>
                  ) : (
                    <>
                      <Box sx={{ textAlign: 'center', mb: 2 }}>
                        <Button size="small" disabled={loadingMore} onClick={handleLoadEarlier}>
                          {loadingMore ? text('加载中...', 'Loading…') : text('加载更早消息', 'Load earlier messages')}
                        </Button>
                      </Box>
                      {messages.map((message) => {
                        const isOwn = message.sender_id === currentUser.id;
                        return (
                          <Box
                            key={message.id}
                            sx={{
                              display: 'flex',
                              justifyContent: isOwn ? 'flex-end' : 'flex-start',
                              mb: 2,
                            }}
                          >
                            <Paper
                              sx={{
                                p: 2,
                                maxWidth: { xs: '92%', sm: '70%' },
                                overflowWrap: 'anywhere',
                                bgcolor: isOwn ? 'primary.light' : 'grey.100',
                                color: isOwn ? 'white' : 'inherit',
                                opacity: message.deleted ? 0.6 : 1,
                              }}
                            >
                              <Typography variant="body1">
                                {message.deleted ? text('此消息已被删除', 'This message was deleted') : message.content}
                              </Typography>
                              {/* 附件渲染（T76）：图片内联缩略、文件下载链接 */}
                              {!message.deleted && message.attachments && message.attachments.length > 0 && (
                                <Box sx={{ mt: 1, display: 'flex', flexDirection: 'column', gap: 1 }}>
                                  {message.attachments.map((att) => (
                                    isImageAttachment(att) ? (
                                      <a
                                        key={att.id}
                                        href={attachmentUrl(att)}
                                        target="_blank"
                                        rel="noreferrer"
                                      >
                                        <Box
                                          component="img"
                                          src={attachmentUrl(att)}
                                          alt={att.name || text('图片附件', 'Image attachment')}
                                          sx={{
                                            display: 'block',
                                            maxWidth: 220,
                                            maxHeight: 160,
                                            borderRadius: 1,
                                          }}
                                        />
                                      </a>
                                    ) : (
                                      <Typography
                                        key={att.id}
                                        component="a"
                                        href={attachmentUrl(att)}
                                        download={att.name || true}
                                        target="_blank"
                                        rel="noreferrer"
                                        variant="body2"
                                        sx={{
                                          display: 'inline-flex',
                                          alignItems: 'center',
                                          gap: 0.5,
                                          textDecoration: 'underline',
                                          color: isOwn ? 'inherit' : 'primary.main',
                                        }}
                                      >
                                        <AttachFileIcon sx={{ fontSize: 16 }} />
                                        {`${att.name || text('附件', 'Attachment')}${formatAttachmentSize(att.size) ? ` (${formatAttachmentSize(att.size)})` : ''}`}
                                      </Typography>
                                    )
                                  ))}
                                </Box>
                              )}
                              <Typography variant="caption" display="block" sx={{ mt: 1, opacity: 0.7 }}>
                                {formatTime(message.timestamp)}
                                {isOwn && !message.deleted && (message.read ? ` · ${text('已读', 'Read')}` : ` · ${text('未读', 'Unread')}`)}
                              </Typography>
                            </Paper>
                          </Box>
                        );
                      })}
                      {/* WS 乐观消息：ack/广播后由服务端落库消息替换（upsert），失败保留重试 */}
                      {pendingMessages.map((pending) => (
                        <Box
                          key={pending.clientMessageId}
                          sx={{ display: 'flex', justifyContent: 'flex-end', mb: 2 }}
                        >
                          <Paper
                            sx={{
                              p: 2,
                              maxWidth: { xs: '92%', sm: '70%' },
                              overflowWrap: 'anywhere',
                              bgcolor: pending.status === 'failed' ? 'error.main' : 'primary.light',
                              color: 'white',
                              opacity: pending.status === 'failed' ? 0.9 : 0.75,
                            }}
                          >
                            <Typography variant="body1">{pending.content}</Typography>
                            <Box sx={{ mt: 1, display: 'flex', alignItems: 'center', gap: 1 }}>
                              <Typography variant="caption" sx={{ opacity: 0.85 }}>
                                {pending.status === 'pending' ? text('发送中…', 'Sending…') : text('发送失败', 'Failed to send')}
                              </Typography>
                              {pending.status === 'failed' && (
                                <Button
                                  size="small"
                                  color="inherit"
                                  disabled={sending}
                                  onClick={() => handleRetryPending(pending)}
                                >
                                  {text('重试', 'Retry')}
                                </Button>
                              )}
                            </Box>
                          </Paper>
                        </Box>
                      ))}
                    </>
                  )}
                </Box>

                {sendError && (
                  <Alert severity="error" sx={{ mx: 2, mb: 1 }} onClose={() => setSendError(null)}>
                    {sendError}
                  </Alert>
                )}

                {uploadError && (
                  <Alert severity="error" sx={{ mx: 2, mb: 1 }} onClose={() => setUploadError(null)}>
                    {uploadError}
                  </Alert>
                )}

                {/* 待发送附件预览（T76）：可移除 */}
                {pendingAttachments.length > 0 && (
                  <Box sx={{ px: 2, pb: 1, display: 'flex', flexWrap: 'wrap', gap: 1 }}>
                    {pendingAttachments.map((att) => (
                      <Chip
                        key={att.id}
                        size="small"
                        icon={isImageAttachment(att) ? <ImageIcon /> : <AttachFileIcon />}
                        label={`${att.name || text('附件', 'Attachment')}${formatAttachmentSize(att.size) ? ` ${formatAttachmentSize(att.size)}` : ''}`}
                        onDelete={() => removePendingAttachment(att.id)}
                        deleteIcon={<CloseIcon />}
                      />
                    ))}
                  </Box>
                )}

                {/* 隐藏的文件选择入口（图片/文件） */}
                <input
                  ref={imageInputRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp,image/gif"
                  hidden
                  onChange={() => handleAttachmentSelected('image')}
                />
                <input
                  ref={fileInputRef}
                  type="file"
                  hidden
                  onChange={() => handleAttachmentSelected('file')}
                />

                <Box sx={{ p: { xs: 1, sm: 2 }, borderTop: '1px solid', borderColor: 'divider', display: 'flex', alignItems: 'center', gap: { xs: 0.5, sm: 1 } }}>
                  <Button
                    aria-label={text('上传图片', 'Upload image')}
                    title={text('上传图片（≤5MB）', 'Upload image (≤5 MB)')}
                    sx={{ minWidth: { xs: 34, sm: 64 }, px: { xs: 0.5, sm: 1 } }}
                    disabled={!activeId || uploadingAttachment}
                    onClick={() => imageInputRef.current?.click()}
                  >
                    <ImageIcon />
                  </Button>
                  <Button
                    aria-label={text('上传文件', 'Upload file')}
                    title={text('上传文件（≤10MB）', 'Upload file (≤10 MB)')}
                    sx={{ minWidth: { xs: 34, sm: 64 }, px: { xs: 0.5, sm: 1 } }}
                    disabled={!activeId || uploadingAttachment}
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <AttachFileIcon />
                  </Button>
                  {uploadingAttachment && <CircularProgress size={20} sx={{ mr: 1 }} />}
                  <TextField
                    fullWidth
                    size="small"
                    sx={{ flex: '1 1 auto', minWidth: 0 }}
                    placeholder={text('输入消息...', 'Type a message…')}
                    variant="outlined"
                    value={newMessage}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) => setNewMessage(e.target.value)}
                    onKeyDown={event => {
                      if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.keyCode === 229) return;
                      event.preventDefault();
                      void handleSendMessage();
                    }}
                  />
                  <Button
                    variant="contained"
                    endIcon={<SendIcon />}
                    sx={{ ml: { xs: 0, sm: 1 }, px: { xs: 1, sm: 2 }, flexShrink: 0 }}
                    disabled={sending || uploadingAttachment || (!newMessage.trim() && pendingAttachments.length === 0)}
                    onClick={handleSendMessage}
                  >
                    {text('发送', 'Send')}
                  </Button>
                </Box>
              </>
            )}
          </Paper>
        </Grid>
      </Grid>

      <Dialog open={createOpen} onClose={() => setCreateOpen(false)} fullWidth maxWidth="xs">
        <DialogTitle>{text(content.createLabel, view === 'patient' ? 'Contact a doctor or care manager' : 'New conversation')}</DialogTitle>
        <DialogContent>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
            {text(content.participantHint, view === 'patient' ? 'Choose an authorized contact.' : 'Enter the user ID of the patient you want to contact.')}
          </Typography>
          <TextField
            autoFocus
            fullWidth
            label={text('对方用户ID', 'Other user ID')}
            value={participantInput}
            onChange={(e) => setParticipantInput(e.target.value)}
          />
          {createError && (
            <Alert severity="error" sx={{ mt: 2 }}>
              {createError}
            </Alert>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setCreateOpen(false)}>{text('取消', 'Cancel')}</Button>
          <Button variant="contained" disabled={creating || !participantInput.trim()} onClick={handleCreateConversation}>
            {creating ? text('创建中...', 'Creating…') : text('创建', 'Create')}
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
};

export default CommunicationPage;
