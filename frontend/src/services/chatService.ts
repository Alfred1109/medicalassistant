import api from './api';

// 后端通信路由挂载于 /api/communications（见 backend/app/api/routers/communication_router.py），
// 本服务历史上指向不存在的 /chat/* 前缀，已全部修正为后端实际注册的路径。

// 消息类型
export interface ChatMessage {
  id: string;
  content: string;
  sender: 'patient' | 'doctor' | 'system';
  timestamp: Date | string;
  status: 'sent' | 'delivered' | 'read' | 'error';
  conversationId?: string;
  attachments?: Array<{
    id: string;
    type: 'image' | 'file';
    url: string;
    name: string;
  }>;
}

// 对话类型（旧前端形态，仅保留兼容）
export interface Conversation {
  id: string;
  participants: Array<{
    id: string;
    name: string;
    role: 'patient' | 'doctor' | 'healthManager';
  }>;
  lastMessage?: {
    content: string;
    timestamp: Date | string;
    sender: string;
  };
  unreadCount: number;
  createdAt: Date | string;
  updatedAt: Date | string;
}

// ---- 会话附件（T76）：先传后引 ----

// POST /communications/conversations/{id}/attachments 返回的附件引用
export interface AttachmentDto {
  id: string;
  conversation_id?: string;
  kind: 'image' | 'file';
  content_type?: string;
  name: string;
  size?: number;
  url: string;
}

// 图片/文件判别：kind 优先，回落按 content_type（兼容历史消息附件）
export function isImageAttachment(att?: Partial<AttachmentDto> | null): boolean {
  if (!att) return false;
  if (att.kind === 'image') return true;
  if (att.kind === 'file') return false;
  return (att.content_type || '').startsWith('image/');
}

// 附件访问地址：优先后端返回的 url，缺失时按 id 兜底拼接
export function attachmentUrl(att?: Partial<AttachmentDto> | null): string {
  if (!att) return '';
  if (att.url) return att.url;
  return att.id ? `/api/communications/attachments/${att.id}` : '';
}

// 附件大小展示
export function formatAttachmentSize(size?: number): string {
  if (!size || size <= 0) return '';
  if (size < 1024) return `${size}B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)}KB`;
  return `${(size / (1024 * 1024)).toFixed(1)}MB`;
}

// ---- 与后端实际响应对齐的类型（backend/app/services/communication_service.py）----

// GET /communications/conversations 返回的会话条目
// （participant1_id/participant2_id 双人文档结构，other_user 是相对当前用户的对方）
export interface ConversationDto {
  id: string;
  participant1_id: string;
  participant2_id: string;
  type: string;
  status?: string;
  created_at: string;
  last_message_time?: string;
  last_message_preview?: string;
  unread_count: number;
  can_send?: boolean;
  send_block_reason?: string | null;
  other_user?: {
    id: string;
    name: string;
    role: string;
    avatar?: string | null;
  };
}

export interface CareContactDto {
  patient_id?: string;
  id: string;
  name: string;
  role: 'doctor' | 'health_manager' | 'patient';
}

// GET /communications/conversations/{id}/messages 与 POST 同路径返回的消息条目
export interface MessageDto {
  id: string;
  conversation_id: string;
  sender_id: string;
  recipient_id: string;
  content: string;
  type: string;
  timestamp: string; // ISO 字符串
  read: boolean;
  read_at?: string;
  deleted: boolean;
  // WS 广播/message_ack 载荷中的可选幂等键（WS01：同发送者重复投递直接返回既有消息）
  client_message_id?: string;
  attachments?: Array<Partial<AttachmentDto>>;
  metadata?: Record<string, any>;
}

// 创建聊天API服务
export const chatApi = {
  // 仅返回当前诊疗关系中已授权的联系人；服务端会再次验证授权关系。
  async getCareContacts(): Promise<CareContactDto[]> {
    const response = await api.get('/communications/contacts');
    return response.data;
  },

  // 在服务端校验当前授权关系，并复用已有单聊或创建新单聊。
  async createAuthorizedConversation(participantId: string): Promise<{ id: string; created?: boolean }> {
    const response = await api.post('/communications/authorized-conversations', {
      participant_id: participantId,
      type: 'chat',
    });
    return response.data;
  },

  // 获取用户的所有对话（后端 GET /communications/conversations）
  async getConversations(params?: { limit?: number; skip?: number; status?: string }): Promise<ConversationDto[]> {
    try {
      const response = await api.get('/communications/conversations', { params });
      return response.data;
    } catch (error) {
      console.error('获取对话列表失败:', error);
      throw error;
    }
  },

  async fetchAttachment(attachment: Partial<AttachmentDto>, signal?: AbortSignal): Promise<Blob> {
    const path = attachment.id ? attachmentUrl({ id: attachment.id }) : attachmentUrl(attachment);
    const match = path.match(/^\/(?:[^/]+\/)?api\/communications\/attachments\/([a-zA-Z0-9_-]+)$/);
    if (!match) throw new Error('附件地址无效');
    const response = await api.get<Blob>(`/communications/attachments/${match[1]}`, {
      responseType: 'blob', signal,
    });
    return response.data;
  },

  // 获取特定对话的消息（后端 GET /communications/conversations/{id}/messages，
  // 分页参数为 limit / before_id）
  async getMessages(conversationId: string, limit = 30, before?: string): Promise<MessageDto[]> {
    try {
      const params: Record<string, any> = { limit };
      if (before) {
        params.before_id = before;
      }
      const response = await api.get(
        `/communications/conversations/${conversationId}/messages`,
        { params }
      );
      return response.data;
    } catch (error) {
      console.error('获取消息失败:', error);
      throw error;
    }
  },

  // 上传会话附件（后端 POST /communications/conversations/{id}/attachments，
  // multipart/form-data；图片 ≤5MB、文件 ≤10MB，返回 AttachmentDto 引用）
  async uploadAttachment(conversationId: string, file: File): Promise<AttachmentDto> {
    try {
      const formData = new FormData();
      formData.append('file', file);
      const response = await api.post(
        `/communications/conversations/${conversationId}/attachments`,
        formData,
        { headers: { 'Content-Type': 'multipart/form-data' } }
      );
      return response.data;
    } catch (error: any) {
      console.error('上传附件失败:', error);
      throw error;
    }
  },

  // 发送消息（后端 POST /communications/conversations/{id}/messages，
  // body 为 MessageCreate: { content, type?, attachments?, metadata? }，JSON 而非 FormData）
  async sendMessage(
    conversationId: string, content: string, attachments?: AttachmentDto[], clientMessageId?: string,
  ): Promise<MessageDto> {
    try {
      const response = await api.post(
        `/communications/conversations/${conversationId}/messages`,
        {
          content,
          ...(attachments && attachments.length > 0 ? { attachments } : {}),
          ...(clientMessageId ? { client_message_id: clientMessageId } : {}),
        }
      );
      return response.data;
    } catch (error) {
      console.error('发送消息失败:', error);
      throw error;
    }
  },

  // 标记单条消息为已读（后端 PUT /communications/messages/{message_id}/read；
  // 后端无批量已读端点，整段对话请配合 markConversationAsRead）
  async markAsRead(messageId: string): Promise<{ status: string }> {
    try {
      const response = await api.put(`/communications/messages/${messageId}/read`);
      return response.data;
    } catch (error) {
      console.error('标记消息已读失败:', error);
      throw error;
    }
  },

  // 标记对话所有消息为已读（后端 PUT /communications/conversations/{conversation_id}/read）
  async markConversationAsRead(conversationId: string): Promise<{ marked_count: number }> {
    try {
      const response = await api.put(`/communications/conversations/${conversationId}/read`);
      return response.data;
    } catch (error) {
      console.error('标记对话已读失败:', error);
      throw error;
    }
  },

  // 删除消息（后端 DELETE /communications/messages/{message_id}，软删除）
  async deleteMessage(messageId: string): Promise<{ status: string }> {
    try {
      const response = await api.delete(`/communications/messages/${messageId}`);
      return response.data;
    } catch (error) {
      console.error('删除消息失败:', error);
      throw error;
    }
  },

  // 获取未读消息数量（后端 GET /communications/unread-count）
  async getUnreadCount(): Promise<{ count: number }> {
    try {
      const response = await api.get('/communications/unread-count');
      return response.data;
    } catch (error) {
      console.error('获取未读消息数量失败:', error);
      throw error;
    }
  },

  // 获取特定对话详情（后端 GET /communications/conversations/{conversation_id}）
  async getConversation(conversationId: string): Promise<ConversationDto> {
    try {
      const response = await api.get(`/communications/conversations/${encodeURIComponent(conversationId)}`);
      return response.data;
    } catch (error) {
      console.error('获取对话详情失败:', error);
      throw error;
    }
  },

  // 同步离线消息（后端 POST /communications/sync，body 为 { last_sync_time }）
  async syncOfflineMessages(lastSyncTime: string): Promise<MessageDto[]> {
    try {
      const response = await api.post('/communications/sync', {
        last_sync_time: lastSyncTime,
      });
      return response.data;
    } catch (error) {
      console.error('同步离线消息失败:', error);
      throw error;
    }
  }

  // 注意：后端 /api/communications 无消息搜索端点，原 searchMessages 死链已删除
  //（后端能力待建设）。
};
