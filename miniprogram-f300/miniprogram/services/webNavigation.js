function webAppUrl(apiBaseUrl, path) {
  const base = String(apiBaseUrl || '').match(/^(https:\/\/[A-Za-z\d.:-]+(?:\/[A-Za-z\d_-]+)*)\/api\/?$/i);
  return base ? base[1] + path : '';
}

module.exports = { webAppUrl };
