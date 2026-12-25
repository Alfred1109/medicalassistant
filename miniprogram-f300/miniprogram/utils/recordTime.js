// Mongo returns UTC datetimes; older responses omit the zone suffix.
function localRecordTime(value) {
  if (typeof value !== 'string' || !value) return '';
  const timestamp = new Date(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value) ? value : value + 'Z');
  if (!Number.isFinite(timestamp.getTime())) return '';
  const pad = part => String(part).padStart(2, '0');
  const day = [timestamp.getFullYear(), pad(timestamp.getMonth() + 1), pad(timestamp.getDate())].join('-');
  return day + ' ' + pad(timestamp.getHours()) + ':' + pad(timestamp.getMinutes());
}

// Preserve calendar dates; publication timestamps represent instants.
function localRecordDate(value) {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  return localRecordTime(value).slice(0, 10);
}
module.exports = { localRecordTime, localRecordDate };
