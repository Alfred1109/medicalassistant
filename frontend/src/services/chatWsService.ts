/**
 * 医生/患者通信 WebSocket 服务（后端 /ws/chat/{conversation_id}）。
 *
 * 协议确认（backend/app/api/websockets.py + app/core/auth.py，commit 135a5d9）：
 * - 认证：统一登录使用同源 HttpOnly 会话 Cookie；legacy 模式使用 token 查询参数。
 *   transport 先验证配置，统一登录不会读取或发送 localStorage bearer。失效时后端在 accept
 *   前直接 close(1008)（无错误帧）；非会话成员则 accept 后先收到
 *   {"type":"error","error_code":"NOT_CONVERSATION_PARTICIPANT"} 再 close(4403)。
 * - 入站：{"type":"message","content":...,"client_message_id":...}；成功逐帧回
 *   {"type":"message_ack","client_message_id":...,"message":<落库消息>}；失败回
 *   error 帧（INVALID_PAYLOAD / MESSAGE_PERSIST_FAILED / NOT_CONVERSATION_PARTICIPANT），
 *   注意 error 帧不携带 client_message_id。
 * - 广播：落库成功后向房间内所有人（含发送者本人）广播
 *   {"type":"message","message":<落库消息>}，载荷为真实 _id 字符串、UTC timestamp、
 *   sender_id、read/deleted，可能携带 client_message_id。
 * - 心跳：后端无应用层 ping/pong（未知 type 的入站帧被静默忽略，无法做往返探测），
 *   因此不发明私有心跳；保活依赖 uvicorn 协议层 ping，断连后靠本服务的重连 +
 *   页面 REST 轮询兜底。
 * - 已读由 REST/WS 服务统一落库后广播 read_receipt；本服务校验后交给页面更新。
 * - typing 为瞬态事件，本服务不发送也不消费。
 *
 * 设计：独立文件而非并入 chatService.ts——后者是无状态 REST/DTO 层，本文件是
 * 有状态连接生命周期管理器（重连退避、pending 队列、事件回调），职责分开后
 * WS 不可用时页面可以无碍地退回 chatApi 的 REST 方法。
 */

import { API_BASE_URL } from '../config/api';
import { authenticatedWebSocketUrl } from './authSession';
import type { AttachmentDto, MessageDto } from './chatService';

// 广播/ack 载荷比 REST MessageDto 多一个可选幂等键
export interface WsChatMessage extends MessageDto {
  client_message_id?: string;
}

/** 页面侧乐观消息占位（WS 与 REST 两条路径共用同一形状） */
export interface PendingChatMessage {
  clientMessageId: string;
  conversationId: string;
  content: string;
  attachments?: AttachmentDto[];
  status: 'pending' | 'failed';
}

export type ChatWsStatus = 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'degraded';

export interface ChatWsStatusInfo {
  /** degraded 原因：forbidden=非会话成员(4403)，auth=未登录/token 失效(1008)，network=其他 */
  reason?: 'forbidden' | 'auth' | 'network';
  closeCode?: number;
  errorCode?: string;
}

export interface ChatReadReceipt {
  conversation_id: string;
  reader_id: string;
  message_ids: string[];
  read_at: string;
}

/** 只更新当前会话中由本用户发送、由回执读者接收的消息。 */
export function applyChatReadReceipt(
  messages: MessageDto[], receipt: ChatReadReceipt, conversationId: string | null, userId: string,
): MessageDto[] {
  if (receipt.conversation_id !== conversationId || receipt.reader_id === userId) return messages;
  const ids = new Set(receipt.message_ids);
  return messages.map((message) =>
    message.conversation_id === conversationId && message.sender_id === userId &&
    message.recipient_id === receipt.reader_id && ids.has(message.id)
      ? { ...message, read: true, read_at: receipt.read_at }
      : message
  );
}

export interface ChatWsHandlers {
  onReadReceipt?: (receipt: ChatReadReceipt) => void;
  onStatusChange?: (status: ChatWsStatus, info: ChatWsStatusInfo) => void;
  /** 房间广播的落库消息（含本人发送的消息，页面按 id/client_message_id 去重） */
  onBroadcastMessage?: (message: WsChatMessage) => void;
  /** 发送者本人的 ack 帧（与广播可能先后到达，页面用同一 upsert 去重） */
  onAck?: (message: WsChatMessage, clientMessageId: string | null) => void;
}

/** WS 不可用/发送失败时抛出，页面据此回退 REST */
export class ChatWsSendError extends Error {
  readonly errorCode: string;
  constructor(errorCode: string, message?: string) {
    super(message || errorCode);
    this.name = 'ChatWsSendError';
    this.errorCode = errorCode;
  }
}

// ---- 服务端帧类型守卫 ----

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** 宽松校验落库消息载荷：至少有字符串 id 与字符串 timestamp */
function parseServerMessage(value: unknown): WsChatMessage | null {
  if (!isRecord(value)) return null;
  if (typeof value.id !== 'string' || typeof value.timestamp !== 'string') return null;
  return value as unknown as WsChatMessage;
}

type ServerFrame =
  | { kind: 'read_receipt'; receipt: ChatReadReceipt }
  | { kind: 'broadcast'; message: WsChatMessage }
  | { kind: 'ack'; message: WsChatMessage; clientMessageId: string | null }
  | { kind: 'error'; errorCode: string; errorMessage?: string }
  | { kind: 'ignored' };

function parseServerFrame(raw: string): ServerFrame {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return { kind: 'ignored' };
  }
  if (!isRecord(data) || typeof data.type !== 'string') return { kind: 'ignored' };

  if (data.type === 'read_receipt') {
    if (typeof data.conversation_id !== 'string' || typeof data.reader_id !== 'string' ||
        !Array.isArray(data.message_ids) || !data.message_ids.every((id) => typeof id === 'string') ||
        typeof data.read_at !== 'string' || Number.isNaN(Date.parse(data.read_at))) {
      return { kind: 'ignored' };
    }
    return { kind: 'read_receipt', receipt: data as unknown as ChatReadReceipt };
  }
  if (data.type === 'message') {
    const message = parseServerMessage(data.message);
    return message ? { kind: 'broadcast', message } : { kind: 'ignored' };
  }
  if (data.type === 'message_ack') {
    const message = parseServerMessage(data.message);
    if (!message) return { kind: 'ignored' };
    const clientMessageId =
      typeof data.client_message_id === 'string' ? data.client_message_id : null;
    return { kind: 'ack', message, clientMessageId };
  }
  if (data.type === 'error') {
    if (typeof data.error_code !== 'string') return { kind: 'ignored' };
    return {
      kind: 'error',
      errorCode: data.error_code,
      errorMessage: typeof data.message === 'string' ? data.message : undefined,
    };
  }
  // user_joined / user_left / typing / notification_count 等：本轮不消费
  return { kind: 'ignored' };
}

// ---- client_message_id ----

export function generateClientMessageId(): string {
  // crypto.randomUUID 仅在安全上下文（https/localhost）可用，非安全上下文降级
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `cmid-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

// ---- WS 地址推导 ----

/**
 * 从与 REST 同源的 API_BASE_URL 推导 WS 基址（不硬编码 host）：
 * API_BASE_URL 形如 `https://host/api`（绝对）或 `/api`（根相对，最后一段必为 /api）。
 * 后端 WS 路由挂在应用根 /ws/chat/{id}，不在 /api 前缀下，因此去掉末尾 /api 得到基址。
 */
export function resolveChatWsBaseUrl(): string {
  const withoutApi = API_BASE_URL.replace(/\/api\/?$/, '');
  if (/^https?:\/\//i.test(withoutApi)) {
    return withoutApi.replace(/^http/i, 'ws');
  }
  // 根相对路径：挂到当前页面 origin（http→ws / https→wss 由 replace 之外的分支处理）
  return `${window.location.origin.replace(/^http/, 'ws')}${withoutApi}`;
}

// ---- 连接客户端 ----

const RECONNECT_BASE_DELAY_MS = 1_000;
const RECONNECT_MAX_DELAY_MS = 30_000;

interface PendingEntry {
  resolve: (message: WsChatMessage) => void;
  reject: (error: ChatWsSendError) => void;
  settled: boolean;
}

export class ChatWsClient {
  private readonly handlers: ChatWsHandlers;
  private ws: WebSocket | null = null;
  private conversationId: string | null = null;
  private manualClose = false;
  private connectionGeneration = 0;
  private attempt = 0;
  private reconnectTimer: number | null = null;
  private status: ChatWsStatus = 'idle';
  private statusInfo: ChatWsStatusInfo = {};
  private pending = new Map<string, PendingEntry>();

  constructor(handlers: ChatWsHandlers) {
    this.handlers = handlers;
  }

  getStatus(): ChatWsStatus {
    return this.status;
  }

  isConnected(conversationId?: string): boolean {
    return this.ws !== null && this.ws.readyState === WebSocket.OPEN
      && (conversationId === undefined || this.conversationId === conversationId);
  }

  /**
   * 接入指定会话。重复接入同一会话且连接仍在建立/已建立时为 no-op；
   * 切换会话时先断开旧连接。token 缺失不发起连接，直接降级（页面走 REST）。
   */
  connect(conversationId: string): void {
    if (
      this.conversationId === conversationId &&
      (this.status === 'connecting' || this.status === 'connected' || this.status === 'reconnecting')
    ) {
      return;
    }
    this.openConnection(conversationId);
  }

  private async openConnection(conversationId: string): Promise<void> {
    this.disconnect();
    this.manualClose = false;
    this.conversationId = conversationId;

    const generation = this.connectionGeneration;
    this.setStatus('connecting');
    let url: string;
    try {
      url = await authenticatedWebSocketUrl(`${resolveChatWsBaseUrl()}/ws/chat/${encodeURIComponent(conversationId)}`);
    } catch {
      if (generation === this.connectionGeneration) this.setStatus('degraded', { reason: 'auth' });
      return;
    }
    if (generation !== this.connectionGeneration || this.manualClose) return;
    let ws: WebSocket;
    try { ws = new WebSocket(url); } catch { this.scheduleReconnect(); return; }
    this.ws = ws;

    ws.onopen = () => {
      this.attempt = 0;
      this.setStatus('connected');
    };
    ws.onmessage = (event: MessageEvent) => {
      this.handleFrame(event.data);
    };
    ws.onerror = () => {
      // 错误细节由 onclose 统一处理（浏览器总是先 error 后 close）
    };
    ws.onclose = (event: CloseEvent) => {
      this.ws = null;
      this.rejectAllPending(new ChatWsSendError('WS_CLOSED', '连接已断开，消息未送达'));
      if (this.manualClose) {
        this.setStatus('idle');
        return;
      }
      // 4403：非会话成员/会话不存在，重连无意义，降级且不再重试
      if (event.code === 4403) {
        this.setStatus('degraded', { reason: 'forbidden', closeCode: event.code });
        return;
      }
      // 1008：后端在 accept 前的鉴权拒绝（token 缺失/失效），不重试轰炸
      if (event.code === 1008) {
        this.setStatus('degraded', { reason: 'auth', closeCode: event.code });
        return;
      }
      this.scheduleReconnect();
    };
  }

  /** 主动断开（切换会话/卸载页面），不触发重连 */
  disconnect(): void {
    this.connectionGeneration += 1;
    this.manualClose = true;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    const ws = this.ws;
    this.ws = null;
    this.rejectAllPending(new ChatWsSendError('WS_CLOSED', '连接已断开，消息未送达'));
    if (ws) {
      ws.onopen = null;
      ws.onclose = null;
      ws.onmessage = null;
      ws.onerror = null;
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) ws.close();
    }
    this.conversationId = null;
    this.setStatus('idle');
  }

  /**
   * 发送消息，resolve 于服务端 ack（或携带同一 client_message_id 的广播，
   * 两者先到先结算，幂等）。未连接/超时/错误帧时 reject，页面回退 REST 或标记失败。
   */
  send(conversationId: string, content: string, clientMessageId: string): Promise<WsChatMessage> {
    const ws = this.ws;
    if (!ws || !this.isConnected(conversationId)) {
      return Promise.reject(new ChatWsSendError('WS_NOT_CONNECTED', '实时连接未建立'));
    }
    return new Promise<WsChatMessage>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        this.pending.delete(clientMessageId);
        reject(new ChatWsSendError('WS_ACK_TIMEOUT', '等待发送确认超时'));
      }, 10_000);
      this.pending.set(clientMessageId, {
        resolve: (message) => { window.clearTimeout(timer); resolve(message); },
        reject: (error) => { window.clearTimeout(timer); reject(error); },
        settled: false,
      });
      try {
        ws.send(JSON.stringify({ type: 'message', content, client_message_id: clientMessageId }));
      } catch (error) {
        window.clearTimeout(timer);
        this.pending.delete(clientMessageId);
        reject(error);
      }
    });
  }

  private handleFrame(data: unknown): void {
    if (typeof data !== 'string') return;
    const frame = parseServerFrame(data);
    switch (frame.kind) {
      case 'read_receipt':
        this.handlers.onReadReceipt?.(frame.receipt);
        break;
      case 'broadcast':
        // 本人消息的广播先于 ack 到达时，也直接结算 pending（幂等）
        if (frame.message.client_message_id) {
          this.settlePending(frame.message.client_message_id, frame.message);
        }
        this.handlers.onBroadcastMessage?.(frame.message);
        break;
      case 'ack':
        if (frame.clientMessageId) {
          this.settlePending(frame.clientMessageId, frame.message);
        }
        this.handlers.onAck?.(frame.message, frame.clientMessageId);
        break;
      case 'error':
        if (frame.errorCode === 'NOT_CONVERSATION_PARTICIPANT') {
          // 连接期间被移出会话：服务端随后 close(4403)，这里先行降级
          this.rejectAllPending(new ChatWsSendError(frame.errorCode, frame.errorMessage));
          this.setStatus('degraded', { reason: 'forbidden', errorCode: frame.errorCode });
        } else {
          // INVALID_PAYLOAD / MESSAGE_PERSIST_FAILED：error 帧不带 client_message_id，
          // 页面配合「同一时刻至多一条在途消息」的发送守卫即可无歧义映射
          this.rejectAllPending(
            new ChatWsSendError(frame.errorCode, frame.errorMessage || '消息发送失败')
          );
        }
        break;
      default:
        break;
    }
  }

  private settlePending(clientMessageId: string, message: WsChatMessage): void {
    const entry = this.pending.get(clientMessageId);
    if (!entry || entry.settled) return;
    entry.settled = true;
    this.pending.delete(clientMessageId);
    entry.resolve(message);
  }

  private rejectAllPending(error: ChatWsSendError): void {
    for (const [, entry] of this.pending) {
      if (!entry.settled) {
        entry.settled = true;
        entry.reject(error);
      }
    }
    this.pending.clear();
  }

  private scheduleReconnect(): void {
    this.setStatus('reconnecting');
    const delay = Math.min(RECONNECT_MAX_DELAY_MS, RECONNECT_BASE_DELAY_MS * 2 ** this.attempt);
    this.attempt += 1;
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.manualClose && this.conversationId) {
        // 重连路径绕过 connect() 的同会话去重（此时 status 为 reconnecting）
        this.openConnection(this.conversationId);
      }
    }, delay);
  }

  private setStatus(status: ChatWsStatus, info: ChatWsStatusInfo = {}): void {
    this.status = status;
    this.statusInfo = info;
    this.handlers.onStatusChange?.(status, info);
  }
}
