const pendingBySession = new WeakMap();
const QUOTE_LIFETIME_MS = 5 * 60 * 1000;
const MESSAGE_LIMIT = 2000;

function prepare(session, message) {
  if (session?.role !== 'patient' || !session.identityConfirmed || typeof message?.content !== 'string') return null;
  const content = message.content.trim();
  if (!content || !['assistant', 'user'].includes(message.role)) return null;
  const speaker = message.role === 'assistant' ? '康复助手' : '我';
  const prefix = `想请你帮我看看这条康复助手对话。\n\n${speaker}：`;
  const version = message.plan_version_id;
  const suffix = typeof version === 'string' && /^[0-9a-f]{24}$/i.test(version)
    ? `\n\n关联康复方案版本：${version}` : '';
  const available = MESSAGE_LIMIT - prefix.length - suffix.length;
  const excerpt = '…（已节选）';
  const body = content.length <= available
    ? content : content.slice(0, available - excerpt.length).replace(/[\uD800-\uDBFF]$/, '') + excerpt;
  const quote = { text: prefix + body + suffix, expiresAt: Date.now() + QUOTE_LIFETIME_MS };
  pendingBySession.set(session, quote);
  return quote;
}

function discard(session, quote) {
  if (pendingBySession.get(session) === quote) pendingBySession.delete(session);
}

function isUsable(quote) {
  return !!quote && quote.expiresAt > Date.now();
}

function take(session) {
  const quote = pendingBySession.get(session);
  discard(session, quote);
  return isUsable(quote) ? quote : null;
}

module.exports = { prepare, discard, take, isUsable, MESSAGE_LIMIT };
