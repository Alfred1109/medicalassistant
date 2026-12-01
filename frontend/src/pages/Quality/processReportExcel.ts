import * as XLSX from 'xlsx';

export const XLSX_MEDIA_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

const integerMetrics = new Set([
  'selected_total', 'scope_total', 'missing_date_count', 'invalid_date_count',
  'unresolved_patient_count', 'in_review_count', 'completion:total', 'completion:completed',
  'completion:excluded',
]);

function reportValue(section: string, metric: string, value: string): string | number {
  if (section !== 'followups' && section !== 'plans') return value;
  if (integerMetrics.has(metric) || metric.startsWith('status:') || metric.startsWith('publication:')) {
    const count = Number(value);
    if (/^\d+$/.test(value) && Number.isSafeInteger(count)) return count;
  }
  if (section === 'followups' && metric === 'completion:value' && /^(?:0(?:\.\d+)?|1)$/.test(value)) {
    return Number(value);
  }
  return value;
}

/** Convert the scoped server report without recomputing metrics or inferring formulas. */
export function processReportExcel(csv: string, sheetName = '康复过程统计'): ArrayBuffer {
  const input = csv.replace(/^\uFEFF/, '');
  const headings = ['section', 'metric', 'value', 'context'];
  if (input.split(/\r?\n/, 1)[0] !== headings.join(',')) throw new Error('Invalid process report schema');
  const parsed = XLSX.read(input, { type: 'string', raw: true, FS: ',' });
  const rows = XLSX.utils.sheet_to_json<string[]>(parsed.Sheets[parsed.SheetNames[0]],
    { header: 1, raw: true, defval: '', blankrows: false });
  if (rows.length < 2 || rows[0].length !== headings.length
      || headings.some((heading, index) => rows[0][index] !== heading)
      || rows.some(row => row.length !== headings.length)) {
    throw new Error('Invalid process report schema');
  }

  const values = rows.slice(1).map(([section, metric, value, context]) =>
    [section, metric, reportValue(section, metric, value), context]);
  const sheet = XLSX.utils.aoa_to_sheet([headings, ...values]);
  sheet['!cols'] = [{ wch: 14 }, { wch: 32 }, { wch: 37 }, { wch: 70 }];
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, sheetName);
  return XLSX.write(book, { bookType: 'xlsx', type: 'array' });
}
