const api = require('../../../services/api');
const { apiBaseUrl } = require('../../../config');

const ATTACHMENT_ID = /^[0-9a-f]{32}$/i;
const IMAGE_EXTENSIONS = ['jpg', 'jpeg', 'png', 'webp', 'gif'];
const DOCUMENT_TYPES = {
  'application/pdf': 'pdf',
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.ms-excel': 'xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.ms-powerpoint': 'ppt',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
};
const TEXT_TYPES = { 'text/plain': 'txt', 'text/csv': 'csv' };
const PICKER_EXTENSIONS = {
  image: IMAGE_EXTENSIONS,
  document: [...Object.values(DOCUMENT_TYPES), ...Object.values(TEXT_TYPES)],
  video: ['mp4'],
};
const TEXT_PREVIEW_BYTES = 32768;
const IMAGE_CONTENT_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const IMAGE_BYTE_LIMIT = 5 * 1024 * 1024;
const FILE_BYTE_LIMIT = 10 * 1024 * 1024;

function attachmentFile(row) {
  if (!row || typeof row.id !== 'string' || !ATTACHMENT_ID.test(row.id)) return null;
  const contentType = String(row.content_type || '').split(';', 1)[0].trim().toLowerCase();
  const documentType = Object.prototype.hasOwnProperty.call(DOCUMENT_TYPES, contentType) ? DOCUMENT_TYPES[contentType] : '';
  const image = IMAGE_CONTENT_TYPES.has(contentType);
  const video = contentType === 'video/mp4';
  const text = Object.prototype.hasOwnProperty.call(TEXT_TYPES, contentType);
  const fileType = text ? TEXT_TYPES[contentType] : documentType;
  return {
    id: row.id,
    name: typeof row.name === 'string' && row.name.trim() ? row.name : (image ? '图片' : '附件'),
    image, video, text, fileType, canPreview: image || video || !!fileType,
    label: image ? '图片' : (video ? '视频' : (fileType ? fileType.toUpperCase() : '文件')),
  };
}

function pickAttachment(runtime, source) {
  const image = source === 'image';
  const method = image ? runtime.chooseMedia : runtime.chooseMessageFile;
  if (!method) return Promise.reject(new Error('当前微信版本无法选择附件。'));
  const options = image
    ? { count: 1, mediaType: ['image'], sourceType: ['album', 'camera'], sizeType: ['compressed'] }
    : { count: 1, type: source === 'video' ? 'video' : 'file',
      ...(source === 'document' && { extension: PICKER_EXTENSIONS.document }) };
  return new Promise((resolve, reject) => method.call(runtime, {
    ...options,
    success: ({ tempFiles }) => {
      const file = tempFiles?.[0];
      if (!file) return resolve(null);
      const path = file.tempFilePath || file.path;
      const name = file.name || String(path || '').split('/').pop();
      const extension = String(name || '').split('.').pop().toLowerCase();
      if (!PICKER_EXTENSIONS[source].includes(extension)) {
        const supported = { image: 'JPG、PNG、GIF 或 WebP 图片', document: 'PDF、Office、TXT 或 CSV 文档', video: 'MP4 视频' };
        return reject(new Error('请选择' + supported[source] + '。'));
      }
      const limit = image ? IMAGE_BYTE_LIMIT : FILE_BYTE_LIMIT;
      if (!Number.isFinite(file.size) || file.size <= 0 || file.size > limit) {
        return reject(new Error(image ? '请选择 5 MB 以内的图片。' : '请选择 10 MB 以内的附件。'));
      }
      if (!path) return reject(new Error('无法读取所选附件。'));
      resolve({ path, name });
    },
    fail: error => {
      if (/cancel/i.test(error?.errMsg || '')) return resolve(null);
      reject(new Error('无法选择附件，请检查微信权限后重试。'));
    },
  }));
}

function downloadAttachment(runtime, attachmentId, onTask) {
  const token = api.getAccessToken();
  const base = String(apiBaseUrl || '').replace(/\/+$/, '');
  if (!ATTACHMENT_ID.test(attachmentId) || !/^https:\/\//i.test(base) || !token) {
    return Promise.reject(new Error('无法验证附件会话，请重新登录后重试。'));
  }
  if (!runtime.downloadFile) return Promise.reject(new Error('当前微信版本无法下载附件。'));
  return new Promise((resolve, reject) => {
    const task = runtime.downloadFile({
      url: `${base}/communications/attachments/${attachmentId}`,
      header: { Authorization: `Bearer ${token}` },
      timeout: 30000,
      success(response) {
        if (response.statusCode === 200 && response.tempFilePath) return resolve(response.tempFilePath);
        const error = new Error(response.statusCode === 403 ? '当前已无权查看该附件。'
          : response.statusCode === 404 ? '该附件已无法读取。' : '附件下载失败，请重试。');
        error.statusCode = response.statusCode;
        reject(error);
      },
      fail() { reject(new Error('附件下载失败，请检查网络后重试。')); },
    });
    onTask(task);
  });
}

function showAttachment(runtime, attachment, path) {
  const method = attachment.image ? runtime.previewImage
    : (attachment.video ? runtime.previewMedia : runtime.openDocument);
  if (!method) return Promise.reject(new Error('当前微信版本无法预览该附件。'));
  const options = attachment.image
    ? { current: path, urls: [path], showmenu: false }
    : (attachment.video
      ? { sources: [{ url: path, type: 'video' }], showmenu: false }
      : { filePath: path, fileType: attachment.fileType, showMenu: false });
  return new Promise((resolve, reject) => method.call(runtime, {
    ...options, success: resolve, fail: () => reject(new Error('无法预览该附件，请重试。')),
  }));
}

function readTextAttachment(runtime, path) {
  const fs = runtime.getFileSystemManager?.();
  if (!fs?.stat || !fs.readFile) return Promise.reject(new Error('当前微信版本无法预览文本附件。'));
  return new Promise((resolve, reject) => {
    const fail = () => reject(new Error('无法读取文本附件，请重试。'));
    fs.stat({ path, fail, success: ({ stats }) => {
      const size = stats?.size;
      if (!Number.isSafeInteger(size) || size < 1) return fail();
      fs.readFile({ filePath: path, encoding: 'utf8', length: Math.min(size, TEXT_PREVIEW_BYTES), fail,
        success: ({ data }) => {
          if (typeof data !== 'string') return fail();
          resolve({ content: data, truncated: size > TEXT_PREVIEW_BYTES });
        } });
    } });
  });
}

module.exports = { attachmentFile, pickAttachment, downloadAttachment, showAttachment, readTextAttachment };
