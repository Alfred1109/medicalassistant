// 同源部署前缀；浏览器路由与旧的 /api 拼接调用共用该前缀。
export const API_PREFIX = (import.meta.env.VITE_API_PREFIX ?? '').replace(/\/+$/, '');
// API_BASE_URL 单属主在 config/api.ts，消费方直接从 '../config/api' 引入。

// 本地存储键名
export const STORAGE_KEYS = {
  TOKEN: 'token',
  REFRESH_TOKEN: 'refresh_token',
  USER: 'user',
  PREFERENCES: 'preferences',
  TOKEN_EXPIRY: 'token_expiry'
};
