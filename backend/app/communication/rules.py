"""Pure communication attachment constants and exception hierarchy."""

import os
from pathlib import Path

COMMUNICATION_MEDIA_DIR = Path(os.getenv(
    "COMMUNICATION_MEDIA_DIR",
    str(Path(__file__).resolve().parents[2] / "data" / "communication-attachments")))
ATTACHMENTS_COLLECTION = "communication_attachments"

# 上传角色门槛：医护与患者会话参与者（admin 不参与会话沟通）
ATTACHMENT_UPLOAD_ROLES = ("doctor", "health_manager", "patient")
# 图片 ≤5MB；文件 ≤10MB；类型白名单
ATTACHMENT_IMAGE_TYPES = {
    "image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp", "image/gif": ".gif",
}
ATTACHMENT_FILE_TYPES = {
    "application/pdf": ".pdf", "text/plain": ".txt", "text/csv": ".csv",
    "application/msword": ".doc",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
    "application/vnd.ms-excel": ".xls",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx",
    "application/vnd.ms-powerpoint": ".ppt",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation": ".pptx",
    "application/zip": ".zip",
    "video/mp4": ".mp4",
}
MAX_IMAGE_ATTACHMENT_BYTES = 5 * 1024 * 1024
MAX_FILE_ATTACHMENT_BYTES = 10 * 1024 * 1024


class CommunicationAttachmentError(ValueError):
    """附件域错误基类（ValueError 子类：兼容 send_message 既有 ValueError 语义）。"""

    def __init__(self, message: str, status_code: int = 400):
        super().__init__(message)
        self.status_code = status_code


class CommunicationAttachmentAccessError(CommunicationAttachmentError):
    """附件访问/归属错误（非参与者、引用他人附件等）。"""

    def __init__(self, message: str, status_code: int = 403):
        super().__init__(message, status_code)


class CommunicationAttachmentInvalidError(CommunicationAttachmentError):
    """附件无效（类型/大小不合法、附件不存在、已被其他消息引用等）。"""

    def __init__(self, message: str, status_code: int = 422):
        super().__init__(message, status_code)
