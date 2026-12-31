import VoiceInput from '../../components/common/VoiceInput';
import { messageBubble } from '../../components/common/messageBubble';
import React from 'react';
import { formatAppDate } from '../../utils/dateTime';
import { useSelector } from 'react-redux';
import { Link, useLocation, useMatch, useParams, useNavigate, useSearchParams } from 'react-router-dom';
import { WorkspaceHistory } from '../../components/Layout/useWorkspaceHistory';
import { apiErrorMessage } from '../../services/patientErrors';
import {
  Box,
  Typography,
  Paper,
  Grid,
  Stack,
  List,
  ListItem,
  ListItemText,
  ListItemAvatar,
  ListItemButton,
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
import { Assistant as SmartToyOutlined, Contact as ChatBubbleOutlineIcon } from '../../components/common/LineIcons';
import PatientAssistant from '../Patient/PatientAssistant';
import SendIcon from '@mui/icons-material/Send';
import PersonIcon from '@mui/icons-material/Person';
import LocalHospitalIcon from '@mui/icons-material/LocalHospital';
import RefreshIcon from '@mui/icons-material/Refresh';
import AddIcon from '@mui/icons-material/Add';
import ImageIcon from '@mui/icons-material/Image';
import AttachFileIcon from '@mui/icons-material/AttachFile';
import CloseIcon from '@mui/icons-material/Close';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import { useInterface } from '../../interface/InterfaceProvider';
import type { RootState } from '../../store';
import { chatApi, isImageAttachment, formatAttachmentSize } from '../../services/chatService';
import type { ConversationDto, MessageDto, AttachmentDto, CareContactDto } from '../../services/chatService';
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

import MessageAttachment from './MessageAttachment';
import PatientDoctorHandoff from '../../components/Communication/PatientDoctorHandoff';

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
type ConversationDraft = { text: string; attachments: AttachmentDto[] };
const EMPTY_DRAFT: ConversationDraft = { text: '', attachments: [] };

const viewContent = {
  'medical-staff': {
    title: '医患沟通',
    createLabel: '新建会话',
    ParticipantIcon: PersonIcon,
    roleLabel: (role?: string) => role === 'patient' ? '患者' : role || '',
  },
  patient: {
    title: '医患消息',
    createLabel: '联系医生/康复治疗师',
    ParticipantIcon: LocalHospitalIcon,
    roleLabel: (role?: string) => role === 'doctor' ? '医生' : role === 'health_manager' ? '康复治疗师' : role || '',
  },
};

const CommunicationPage: React.FC<{ view: CommunicationView }> = ({ view }) => {
  const [searchParams, setSearchParams] = useSearchParams();
  const { text } = useInterface();
  const content = viewContent[view];
  const { ParticipantIcon } = content;
  const currentUser = useSelector((state: RootState) => state.auth.user);

  const navigate = useNavigate();
  const location = useLocation();
  const history = React.useContext(WorkspaceHistory);
  const assistantEntry = useMatch('/app/patient/assistant');
  const isPatient = view === 'patient' && currentUser?.role === 'patient';
  const assistantOpen = isPatient && !searchParams.has('conversation') &&
    (Boolean(assistantEntry) || searchParams.get('channel') === 'assistant');
  // Keep an opened assistant's unsent draft in this account's memory, never in the clinician composer.
  const [assistantVisited, setAssistantVisited] = React.useState(assistantOpen);
  React.useEffect(() => {
    if (assistantOpen) setAssistantVisited(true);
  }, [assistantOpen]);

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

  // Component lifetime is scoped to the account. Clinical drafts stay in memory.
  const [drafts, setDrafts] = React.useState(new Map<string, ConversationDraft>());
  const [returnPrompt, setReturnPrompt] = React.useState(false);
  const source = location.state?.followUpReturn as { path?: unknown; returnTo?: unknown } | undefined;
  const followUpReturn = isPatient && typeof source?.path === 'string' && /^\/app\/follow-ups\/[a-f\d]{24}$/i.test(source.path)
    ? source : undefined;
  const { text: newMessage, attachments: pendingAttachments } = activeId ? drafts.get(activeId) ?? EMPTY_DRAFT : EMPTY_DRAFT;
  const [attachmentUploads, setAttachmentUploads] = React.useState(new Set<string>());
  const uploadingAttachment = !!activeId && attachmentUploads.has(activeId);
  const [uploadError, setUploadError] = React.useState<string | null>(null);
  const readOnlyConversations = React.useRef(new Set<string>());
  const imageInputRef = React.useRef<HTMLInputElement | null>(null);
  const fileInputRef = React.useRef<HTMLInputElement | null>(null);
  const [createOpen, setCreateOpen] = React.useState(false);
  const [contacts, setContacts] = React.useState<CareContactDto[]>([]);
  const [contactsLoading, setContactsLoading] = React.useState(false);
  const [activeDetails, setActiveDetails] = React.useState<ConversationDto | null>(null);
  const [creating, setCreating] = React.useState(false);
  const [createError, setCreateError] = React.useState<string | null>(null);

  // WS 实时通道状态与乐观消息
  const [wsStatus, setWsStatus] = React.useState<ChatWsStatus>('idle');
  const [wsInfo, setWsInfo] = React.useState<ChatWsStatusInfo>({});
  const [pendingMessages, setPendingMessages] = React.useState<PendingChatMessage[]>([]);
  const [sendError, setSendError] = React.useState<string | null>(null);

  const activeIdRef = React.useRef<string | null>(null);
  const openRevision = React.useRef(0);
  const listRevision = React.useRef(0);
  const inFlightSend = React.useRef(false);
  const activeConversation = conversations.find(conversation => conversation.id === activeId) ||
    (activeDetails?.id === activeId ? activeDetails : null);
  const canSend = activeConversation?.can_send === true;
  const question = isPatient ? history?.previous?.exerciseReturn?.question : undefined;
  const messageInput = React.useRef<HTMLInputElement>(null);
  const [questionUsed, setQuestionUsed] = React.useState(false);
  const conversationPending = pendingMessages.filter(pending => pending.conversationId === activeId);

  const updateDraft = React.useCallback((conversationId: string, update: (draft: ConversationDraft) => ConversationDraft) => {
    setDrafts(previous => {
      const next = new Map(previous);
      const draft = update(previous.get(conversationId) ?? EMPTY_DRAFT);
      if (draft.text || draft.attachments.length) next.set(conversationId, draft);
      else next.delete(conversationId);
      return next;
    });
  }, []);

  React.useEffect(() => {
    const scoped = new Map(conversations.map(item => [item.id, item]));
    if (activeDetails && !scoped.has(activeDetails.id)) scoped.set(activeDetails.id, activeDetails);
    scoped.forEach(item => {
      if (item.can_send === false) readOnlyConversations.current.add(item.id);
      else if (item.can_send === true) readOnlyConversations.current.delete(item.id);
    });
    const blocked = [...scoped.values()].filter(item => item.can_send === false);
    if (!blocked.length) return;
    setDrafts(previous => {
      if (!blocked.some(item => previous.has(item.id))) return previous;
      const next = new Map(previous);
      blocked.forEach(item => next.delete(item.id));
      return next;
    });
  }, [conversations, activeDetails]);

  React.useEffect(() => () => {
    openRevision.current += 1;
    listRevision.current += 1;
  }, []);

  const mergeMessages = React.useCallback((conversationId: string, incoming: MessageDto[]) => {
    const scoped = incoming.filter(message => message.conversation_id === conversationId);
    setMessages((previous) => {
      if (activeIdRef.current !== conversationId) return previous;
      const byId = new Map(previous.map(message => [message.id, message]));
      for (const message of scoped) {
        const existing = byId.get(message.id);
        byId.set(message.id, existing?.deleted ? existing : {
          ...message,
          read: Boolean(existing?.read || message.read),
          read_at: message.read_at || existing?.read_at,
        });
      }
      return Array.from(byId.values()).sort((a, b) => a.id.localeCompare(b.id));
    });
    const acknowledged = new Set(scoped.filter(message => message.sender_id === currentUser?.id)
      .map(message => message.client_message_id).filter(Boolean));
    if (acknowledged.size) {
      setPendingMessages(previous => previous.filter(message =>
        message.conversationId !== conversationId || !acknowledged.has(message.clientMessageId)));
    }
  }, [currentUser?.id]);

  const markPendingFailed = React.useCallback((clientMessageId: string) => {
    setPendingMessages((prev) =>
      prev.map((p) =>
        p.clientMessageId === clientMessageId ? { ...p, status: 'failed' as const } : p
      )
    );
  }, []);

  const loadConversations = React.useCallback(async (silent = false) => {
    const revision = ++listRevision.current;
    if (!silent) setConversationsLoading(true);
    try {
      const data = await chatApi.getConversations({ limit: CONVERSATIONS_PAGE_SIZE });
      if (revision !== listRevision.current) return;
      setConversations(data);
      setConversationsError(null);
    } catch (error: any) {
      if (revision === listRevision.current) setConversationsError(apiErrorMessage(error, text('加载会话列表失败', 'Could not load conversations.')));
    } finally {
      if (revision === listRevision.current) setConversationsLoading(false);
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
  React.useEffect(() => () => {
    if (conversationsRefreshTimerRef.current !== null) window.clearTimeout(conversationsRefreshTimerRef.current);
  }, []);

  // WS 接通（含断线重连成功）后用 REST 回补断连窗口内可能漏掉的消息
  const backfillAfterReconnect = React.useCallback(async () => {
    const conversationId = activeIdRef.current;
    const revision = openRevision.current;
    if (!conversationId) return;
    try {
      const data = await chatApi.getMessages(conversationId, MESSAGES_PAGE_SIZE);
      if (revision === openRevision.current) mergeMessages(conversationId, data);
    } catch {
      // 回补失败由消息轮询兜底
    }
    loadConversations(true);
  }, [loadConversations, mergeMessages]);

  const wsClientRef = React.useRef<ChatWsClient | null>(null);
  const onServerMessageRef = React.useRef<(message: WsChatMessage) => void>(() => {});
  onServerMessageRef.current = (message) => {
    const currentId = activeIdRef.current;
    mergeMessages(message.conversation_id, [message]);
    if (currentId && message.conversation_id === currentId) {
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

  const selectConversation = React.useCallback((conversationId: string | null) => {
    const revision = ++openRevision.current;
    activeIdRef.current = conversationId;
    setActiveId(conversationId);
    setActiveDetails(null);
    setMessages([]);
    setMessagesError(null);
    setMessagesLoading(Boolean(conversationId));
    setLoadingMore(false);
    setUploadError(null);
    setSendError(null);
    return revision;
  }, []);

  // 打开会话后拉取最新一页，并标记已读。
  const openConversation = React.useCallback(async (conversationId: string) => {
    const revision = selectConversation(conversationId);
    void chatApi.getConversation(conversationId).then(details => {
      if (revision === openRevision.current) setActiveDetails(details);
    }).catch(() => {});
    try {
      const data = await chatApi.getMessages(conversationId, MESSAGES_PAGE_SIZE);
      if (revision !== openRevision.current) return;
      mergeMessages(conversationId, data);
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
  }, [loadConversations, loadUnreadTotal, mergeMessages, selectConversation]);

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

  const { patientId } = useParams();
  const selectConversationLink = (id: string | null, assistant = false) => {
    const next = new URLSearchParams(searchParams);
    if (assistant) next.set('channel', 'assistant');
    else next.delete('channel');
    if (id) next.set('conversation', id);
    else next.delete('conversation');
    if (assistantEntry) {
      if (!assistant) navigate({ pathname: '/app/patient/communications', search: next.toString() }, { replace: true });
      return;
    }
    // Entering a thread hides the list on phones. Keep one history step for
    // that transition, not one step per conversation selected on desktop.
    const closing = !assistant && !id;
    if (closing && history?.previous && location.state?.inboxKey === history.previous.key) {
      history.back(location.pathname);
      return;
    }
    const entering = !closing && !assistantOpen && !searchParams.has('conversation');
    setSearchParams(next, {
      replace: !entering,
      state: entering ? { ...location.state, inboxKey: location.key } : location.state,
    });
  };

  // The URL identifies the conversation. All read/write access stays with the chat API.
  const requestedConversationId = patientId ? null : searchParams.get('conversation');
  React.useLayoutEffect(() => {
    if (!currentUser || requestedConversationId === activeIdRef.current) return;
    if (requestedConversationId && /^[a-f\d]{24}$/i.test(requestedConversationId)) {
      void openConversation(requestedConversationId);
    } else if (activeIdRef.current) {
      selectConversation(null);
    }
  }, [requestedConversationId, currentUser, openConversation, selectConversation]);

  // 当前会话消息轮询：WS 在线时 60s 仅作漂移修正；断连/降级时恢复 15s 兜底
  React.useEffect(() => {
    if (!activeId) return;
    const interval = wsStatus === 'connected' ? MESSAGES_POLL_WS_MS : MESSAGES_POLL_FALLBACK_MS;
    const timer = window.setInterval(async () => {
      if (activeIdRef.current !== activeId) return;
      const revision = openRevision.current;
      try {
        const data = await chatApi.getMessages(activeId, MESSAGES_PAGE_SIZE);
        if (revision === openRevision.current && activeIdRef.current === activeId) mergeMessages(activeId, data);
      } catch {
        // 轮询失败静默等待下一轮
      }
    }, interval);
    return () => window.clearInterval(timer);
  }, [activeId, wsStatus, mergeMessages]);

  const handleLoadEarlier = async () => {
    if (!activeId || messages.length === 0 || loadingMore) return;
    const revision = openRevision.current;
    setLoadingMore(true);
    try {
      const earlier = await chatApi.getMessages(activeId, MESSAGES_PAGE_SIZE, messages[0].id);
      if (revision === openRevision.current) mergeMessages(activeId, earlier);
    } catch (error: any) {
      if (revision === openRevision.current) setMessagesError(apiErrorMessage(error, text('加载更早消息失败', 'Could not load earlier messages.')));
    } finally {
      if (revision === openRevision.current) setLoadingMore(false);
    }
  };

  // 附件上传（T76）：选中即上传（先传后引），成功后加入待发送引用列表
  const handleAttachmentSelected = async (kind: 'image' | 'file') => {
    const input = kind === 'image' ? imageInputRef.current : fileInputRef.current;
    const file = input?.files?.[0];
    if (input) input.value = '';
    if (!file || !activeId || !canSend || uploadingAttachment) return;
    const limit = kind === 'image' ? MAX_IMAGE_ATTACHMENT_BYTES : MAX_FILE_ATTACHMENT_BYTES;
    if (file.size > limit) {
      setUploadError(kind === 'image' ? text('图片不能超过 5MB', 'Images must be 5 MB or smaller.') : text('文件不能超过 10MB', 'Files must be 10 MB or smaller.'));
      return;
    }
    const revision = openRevision.current;
    setAttachmentUploads(previous => new Set(previous).add(activeId));
    setUploadError(null);
    try {
      const saved = await chatApi.uploadAttachment(activeId, file);
      if (!readOnlyConversations.current.has(activeId)) {
        updateDraft(activeId, draft => ({ ...draft, attachments: [...draft.attachments, saved] }));
      }
    } catch (error: any) {
      if (revision === openRevision.current) setUploadError(apiErrorMessage(error, text('上传附件失败', 'Attachment upload failed.')));
    } finally {
      setAttachmentUploads(previous => {
        const next = new Set(previous);
        next.delete(activeId);
        return next;
      });
    }
  };

  const removePendingAttachment = (attachmentId: string) => {
    if (activeId) updateDraft(activeId, draft => ({
      ...draft, attachments: draft.attachments.filter(item => item.id !== attachmentId),
    }));
  };

  const sendPending = async (pending: PendingChatMessage) => {
    const { conversationId, clientMessageId, content, attachments } = pending;
    if (inFlightSend.current || !canSend || activeIdRef.current !== conversationId) return;
    inFlightSend.current = true;
    const revision = openRevision.current;
    setSending(true);
    setSendError(null);
    setPendingMessages(previous => [
      ...previous.filter(message => message.clientMessageId !== clientMessageId),
      { ...pending, status: 'pending' },
    ]);
    try {
      const client = wsClientRef.current;
      const saved = client?.isConnected(conversationId) && !attachments?.length
        ? await client.send(conversationId, content, clientMessageId)
        : await chatApi.sendMessage(conversationId, content, attachments, clientMessageId);
      if (saved.conversation_id !== conversationId) {
        throw new Error(text('收到的消息确认与当前会话不符，请重试。', 'The send confirmation belongs to another conversation. Retry.'));
      }
      mergeMessages(conversationId, [saved]);
      setPendingMessages(previous => previous.filter(message => message.clientMessageId !== clientMessageId));
      scheduleConversationsRefresh();
    } catch (error) {
      markPendingFailed(clientMessageId);
      if (revision === openRevision.current) {
        setSendError(error instanceof ChatWsSendError && error.errorCode === 'MESSAGE_PERSIST_FAILED'
          ? text('消息落库失败，请重试', 'Message could not be saved. Retry.')
          : apiErrorMessage(error, text('发送失败，请重试', 'Message failed to send. Retry.')));
      }
    } finally {
      inFlightSend.current = false;
      setSending(false);
    }
  };

  const handleSendMessage = () => {
    const content = newMessage.trim();
    if (!activeId || !canSend || activeIdRef.current !== activeId || inFlightSend.current || uploadingAttachment
        || (!content && !pendingAttachments.length)) return;
    const payload = content || (isImageAttachment(pendingAttachments[0]) ? '[图片]' : '[附件]');
    updateDraft(activeId, () => EMPTY_DRAFT);
    void sendPending({
      conversationId: activeId,
      clientMessageId: generateClientMessageId(),
      content: payload,
      attachments: pendingAttachments,
      status: 'pending',
    });
  };

  const target = !isPatient ? patientId : undefined;
  const contactRevision = React.useRef(0);
  const openContacts = async (filter?: string) => {
    const revision = ++contactRevision.current;
    setCreateOpen(true);
    setContactsLoading(true);
    setCreateError(null);
    setContacts([]);
    try {
      const rows = await chatApi.getCareContacts();
      if (revision !== contactRevision.current) return;
      const matches = rows.filter(row => row.role === 'patient' && row.patient_id === filter);
      setContacts(filter ? (matches.length === 1 ? matches : []) : rows);
    } catch (error) {
      if (revision !== contactRevision.current) return;
      setCreateError(apiErrorMessage(error, text('加载联系人失败', 'Could not load contacts.')));
    } finally {
      if (revision === contactRevision.current) setContactsLoading(false);
    }
  };

  React.useLayoutEffect(() => {
    if (target) void openContacts(target);
    else setCreateOpen(false);
    return () => { contactRevision.current++; };
  }, [target]);

  const closeContacts = () => {
    if (creating) return;
    contactRevision.current++;
    setCreateOpen(false);
    if (target) navigate('..', { relative: 'path', replace: true });
  };

  const handleCreateConversation = async (contact: CareContactDto) => {
    if (creating) return;
    const revision = contactRevision.current;
    setCreating(true);
    setCreateError(null);
    try {
      const { id } = await chatApi.createAuthorizedConversation(contact.id);
      await loadConversations(true);
      if (revision !== contactRevision.current) return;
      setCreateOpen(false);
      if (target) {
        navigate({ pathname: '..', search: '?conversation=' + encodeURIComponent(id) }, {
          relative: 'path', replace: true, state: { contactPatient: target, actorId: currentUser?.id },
        });
      } else selectConversationLink(id);
    } catch (error) {
      if (revision !== contactRevision.current) return;
      setCreateError(apiErrorMessage(error, text('创建会话失败', 'Could not create the conversation.')));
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
        <ListItem button onClick={() => { if (!isActive) selectConversationLink(conv.id); }} selected={isActive}>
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
                    label={other?.role === 'patient' ? text('患者', 'Patient') : other?.role === 'doctor' ? text('医生', 'Doctor') : other?.role === 'health_manager' ? text('康复治疗师', 'Rehabilitation therapist') : content.roleLabel(other?.role)}
                    variant="outlined"
                  />
                )}
              </Box>
            }
            secondary={
              <Box component="span" sx={{ display: 'flex', gap: 1, justifyContent: 'space-between' }}>
                <Typography component="span" variant="body2" noWrap>
                  {drafts.has(conv.id) ? text('有未发送草稿', 'Unsent draft') : conv.last_message_preview || text('暂无消息', 'No messages yet')}
                </Typography>
                {conv.last_message_time && <Typography component="span" variant="caption" sx={{ flexShrink: 0 }}>
                  {formatTime(conv.last_message_time)}
                </Typography>}
              </Box>
            }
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

  const showingThread = assistantOpen || Boolean(activeId);
  return (
    <Box>
      {followUpReturn && <Button onClick={() => {
        if (drafts.size) setReturnPrompt(true);
        else navigate(followUpReturn.path as string, { state: { returnTo: followUpReturn.returnTo } });
      }}>{text('返回随访安排', 'Back to follow-up')}</Button>}
      <Dialog open={returnPrompt} onClose={() => setReturnPrompt(false)}>
        <DialogTitle>{text('放弃未发送的消息？', 'Discard unsent messages?')}</DialogTitle>
        <DialogActions>
          <Button onClick={() => { if (followUpReturn) navigate(followUpReturn.path as string,
            { state: { returnTo: followUpReturn.returnTo } }); }}>{text('放弃并返回', 'Discard and return')}</Button>
          <Button autoFocus onClick={() => setReturnPrompt(false)}>{text('继续填写', 'Keep editing')}</Button>
        </DialogActions>
      </Dialog>
      <Box sx={{ display: {xs: showingThread ? 'none' : 'flex',md:'flex'}, alignItems: 'center', justifyContent: 'space-between', mb: 2, gap: 1, flexWrap: 'wrap' }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, minWidth: 0 }}>
          <Typography variant="h5" component="h1" data-communication-title="">
            {text(content.title, view === 'patient' ? 'Doctor messages' : 'Patient messages')}
          </Typography>
          {unreadTotal > 0 && (
            <Chip color="primary" size="small" label={text(`未读 ${unreadTotal}`, `${unreadTotal} unread`)} />
          )}
        </Box>
        <Box sx={{display:'flex',alignItems:'center',gap:1,flexWrap:'wrap'}}>
          {view === 'patient' ? (!assistantOpen && <PatientDoctorHandoff compact />) : <Button variant="outlined" startIcon={<AddIcon />} onClick={() => void openContacts()} sx={{ mr: 1 }}>
            {text(content.createLabel, 'New conversation')}
          </Button>}
          <IconButton aria-label={isPatient ? text('刷新列表', 'Refresh list') : text('刷新', 'Refresh')}
            disabled={conversationsLoading} sx={{width:44,height:44}}
            onClick={() => { loadConversations(); loadUnreadTotal(); }}>
            <RefreshIcon />
          </IconButton>
        </Box>
      </Box>

      <Grid container spacing={3}>
        <Grid item xs={12} md={4} sx={{ display: { xs: showingThread ? 'none' : 'block', md: 'block' }, minWidth: 0 }}>
          <Paper sx={{ maxHeight: '70dvh', overflow: 'auto' }}>
            {isPatient && <>
              <ListItemButton selected={assistantOpen} aria-pressed={assistantOpen} sx={{ py: 1.5 }}
                onClick={() => selectConversationLink(null, true)}>
                <ListItemAvatar><Avatar sx={{ bgcolor: 'var(--rehab-lavender-soft)', color:'var(--rehab-lavender)' }}><SmartToyOutlined /></Avatar></ListItemAvatar>
                <ListItemText primary={text('康复助手', 'Rehab assistant')}
                  secondary={text('AI 对话 · 不自动转发', 'Private AI chat')} />
              </ListItemButton>
              <Divider />
            </>}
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
            <Typography color="text.secondary">{isPatient ? text('暂无医护会话', 'No care team conversations') : text('暂无会话', 'No conversations yet')}</Typography>
              </Box>
            ) : (
              <List>{conversations.map(renderConversationItem)}</List>
            )}
          </Paper>
        </Grid>

        <Grid item xs={12} md={8} sx={{ display: { xs: showingThread ? 'block' : 'none', md: 'block' }, minWidth: 0 }}>
          {isPatient && (assistantVisited || assistantOpen) && (
            <Paper hidden={!assistantOpen} sx={{
              height: { xs: 'calc(100dvh - 164px - env(safe-area-inset-bottom))', md: '70vh' },
              minHeight: 420, overflow: 'auto',
              '@container workspace (max-width: 22rem)': { height: 'auto', minHeight: 0 },
            }}>
              <PatientAssistant onBack={() => selectConversationLink(null)} />
            </Paper>
          )}
          {!assistantOpen && <Paper sx={{ height: { xs: 'calc(100dvh - 164px - env(safe-area-inset-bottom))', md: '70vh' }, minHeight: { xs: 360, sm: 480 }, display: 'flex', flexDirection: 'column' }}>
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
                  <IconButton aria-label={text('返回会话列表', 'Back to conversations')} onClick={() => selectConversationLink(null)} sx={{ display: { xs: 'inline-flex', md: 'none' } }}>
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
                  ) : messages.length === 0 && conversationPending.length === 0 ? (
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
                            <Paper elevation={0}
                              sx={{
                                ...messageBubble(isOwn),
                                maxWidth: { xs: '92%', sm: '70%' },
                                opacity: message.deleted ? 0.6 : 1,
                              }}
                            >
                              <Typography variant="body1">
                                {message.deleted ? text('此消息已被删除', 'This message was deleted') : message.content}
                              </Typography>
                              {/* 附件渲染（T76）：图片内联缩略、文件下载链接 */}
                              {!message.deleted && message.attachments && message.attachments.length > 0 && (
                                <Box sx={{ mt: 1, display: 'flex', flexDirection: 'column', gap: 1 }}>
                                  {message.attachments.map(att => (
                                    <MessageAttachment key={att.id || att.url} attachment={att} />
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
                      {conversationPending.map((pending) => (
                        <Box
                          key={pending.clientMessageId}
                          sx={{ display: 'flex', justifyContent: 'flex-end', mb: 2 }}
                        >
                          <Paper elevation={0}
                            sx={{
                              ...messageBubble(true),
                              maxWidth: { xs: '92%', sm: '70%' },
                              bgcolor: pending.status === 'failed' ? 'error.light' : 'primary.light',
                              color: pending.status === 'failed' ? 'error.main' : 'text.primary',
                            }}
                          >
                            <Typography variant="body1">{pending.content}</Typography>
                            {pending.attachments?.map(attachment => (
                              <Typography key={attachment.id} variant="caption" display="block">
                                {attachment.name || text('附件', 'Attachment')}
                              </Typography>
                            ))}
                            <Box sx={{ mt: 1, display: 'flex', alignItems: 'center', gap: 1 }}>
                              <Typography variant="caption" sx={{ opacity: 0.85 }}>
                                {pending.status === 'pending' ? text('发送中…', 'Sending…') : text('发送失败', 'Failed to send')}
                              </Typography>
                              {pending.status === 'failed' && (
                                <Button
                                  size="small"
                                  color="inherit"
                                  disabled={sending || !canSend}
                                  onClick={() => void sendPending(pending)}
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

                {activeConversation?.can_send === false && (
                  <Alert severity="info" sx={{ mx: 2, mb: 1 }}>
                    {activeConversation.send_block_reason === 'care_relationship_ended'
                      ? text('医患管理关系已解除，可查看历史消息。', 'The care relationship has ended. Message history remains available.')
                      : text('当前会话为只读。', 'This conversation is read-only.')}
                  </Alert>
                )}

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

                {question && !questionUsed && canSend && activeId === question.conversationId && !newMessage &&
                  <Button sx={{alignSelf:'flex-start',textAlign:'start',minHeight:44,overflowWrap:'anywhere',mx:1}}
                    onClick={() => {
                      const suggestion = text('我想咨询“' + question.name + '”这个动作：', 'I have a question about ' + question.name + ': ');
                      updateDraft(activeId, draft => draft.text ? draft : {...draft,text:suggestion.slice(0,2000)});
                      setQuestionUsed(true);
                      messageInput.current?.focus();
                    }}>{text('提问时带上动作名称 · ','Include exercise name · ')}{question.name}</Button>}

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

                <Box sx={{ p: { xs: 1, sm: 2 }, borderTop: '1px solid', borderColor: 'divider', display: 'flex', alignItems: 'center', gap: { xs: 0.5, sm: 1 },
                  ...(isPatient && { '@media (max-width: 420px)': {
                    display: 'grid', gridTemplateColumns: '44px 44px 44px 1fr auto',
                    '& .MuiTextField-root': { gridColumn: '1 / 5' },
                  } }),
                }}>
                  <Button
                    aria-label={text('上传图片', 'Upload image')}
                    title={text('上传图片（≤5MB）', 'Upload image (≤5 MB)')}
                    sx={{ minWidth: { xs: 34, sm: 64 }, px: { xs: 0.5, sm: 1 } }}
                    disabled={!canSend || uploadingAttachment}
                    onClick={() => imageInputRef.current?.click()}
                  >
                    <ImageIcon />
                  </Button>
                  <Button
                    aria-label={text('上传文件', 'Upload file')}
                    title={text('上传文件（≤10MB）', 'Upload file (≤10 MB)')}
                    sx={{ minWidth: { xs: 34, sm: 64 }, px: { xs: 0.5, sm: 1 } }}
                    disabled={!canSend || uploadingAttachment}
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <AttachFileIcon />
                  </Button>
                  {uploadingAttachment && <CircularProgress size={20} sx={{ mr: 1 }} />}
                  {isPatient && <VoiceInput compact key={activeId} value={newMessage} disabled={!canSend || sending || uploadingAttachment}
                    limit={2000} onChange={value => updateDraft(activeId, draft => ({ ...draft, text: value }))} />}
                  <TextField
                    fullWidth
                    size="small"
                    sx={{ flex: '1 1 auto', minWidth: 0 }}
                    placeholder={text('输入消息...', 'Type a message…')}
                    disabled={!canSend}
                    variant="outlined"
                    inputRef={messageInput}
                    value={newMessage}
                    onChange={event => {
                      const value = event.target.value;
                      updateDraft(activeId, draft => ({ ...draft, text: value }));
                    }}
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
                    disabled={!canSend || sending || uploadingAttachment || (!newMessage.trim() && pendingAttachments.length === 0)}
                    onClick={handleSendMessage}
                  >
                    {text('发送', 'Send')}
                  </Button>
                </Box>
              </>
            )}
          </Paper>}
        </Grid>
      </Grid>

      <Dialog open={createOpen} onClose={closeContacts} fullWidth maxWidth="xs">
        <DialogTitle>{target ? text('确认联系患者', 'Confirm patient') : text('选择已授权患者', 'Choose an authorized patient')}</DialogTitle>
        <DialogContent dividers>
          {contactsLoading && <CircularProgress size={24} />}
          {createError && <Alert severity="error" action={
            <Button color="inherit" onClick={() => void openContacts(target)}>{text('重试', 'Retry')}</Button>
          }>{createError}</Alert>}
          {!contactsLoading && !createError && contacts.length === 0 && (
            <Stack spacing={1}>
              <Typography color="text.secondary">{target ? text('该患者暂无可用的授权联系账号。', 'No authorized account for this patient.') : text('当前没有已授权联系人。', 'No authorized contacts.')}</Typography>
              {target && <Typography variant="body2" color="text.secondary">{text('关闭后返回会话列表。', 'Close to return to your conversations.')}</Typography>}
            </Stack>
          )}
          <List disablePadding>
            {contacts.map(contact => (
              <ListItemButton key={contact.id} disabled={creating} onClick={() => void handleCreateConversation(contact)}>
                <ListItemText primary={contact.name} secondary={content.roleLabel(contact.role)} />
                {target && <Typography color="primary">{text('发起沟通', 'Start chat')}</Typography>}
              </ListItemButton>
            ))}
          </List>
        </DialogContent>
        <DialogActions>
          {target && !contactsLoading && !createError && contacts.length === 0 && !drafts.size &&
            <Button component={Link} to={currentUser.role === 'health_manager' ? '/app/health-manager/patients' : '/app/doctor/patients'}>
              {text('返回患者列表', 'Back to patients')}
            </Button>}
          <Button disabled={creating} onClick={closeContacts}>{text('关闭', 'Close')}</Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
};

export default function AccountCommunicationPage({ view }: { view: CommunicationView }) {
  const account = useSelector((state: RootState) => state.auth.user);
  return <CommunicationPage key={account ? `${account.id}:${account.role}` : 'signed-out'} view={view} />;
}
