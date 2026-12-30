const { apiBaseUrl } = require('../config');
const prefix = apiBaseUrl.replace(/\/api\/?$/, '') + '/invite?code=';
function valid(code) {
  return typeof code === 'string' && /^[\w-]{32}$/.test(code) && /^https:\/\//.test(prefix);
}
function parse(value) {
  try {
    const url = value.startsWith(prefix) ? value : decodeURIComponent(value);
    const code = url.slice(prefix.length);
    if (url.startsWith(prefix) && valid(code)) return code;
  } catch (_) { /* malformed scan */ }
  return '';
}
function open(value) {
  const code = parse(value);
  if (code) wx.navigateTo({ url: '/pages/invitation/index?code=' + code });
  else wx.showToast({ title: '请扫描本平台的康复邀请二维码', icon: 'none' });
}
function scan() {
  wx.scanCode({ scanType: ['qrCode'], success: ({ result }) => open(result),
    fail: err => { if (!/cancel/i.test(err.errMsg)) wx.showToast({ title: '扫码失败，请重试', icon: 'none' }); } });
}
module.exports = { open, scan, parse, webUrl: code => valid(code) ? prefix + code : '' };
