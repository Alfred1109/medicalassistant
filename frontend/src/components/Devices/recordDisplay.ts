export const READING_TYPES: Record<string, string> = {
  heart_rate: '心率', spo2: '血氧', systolic_pressure: '收缩压',
  diastolic_pressure: '舒张压', body_temperature: '体温', steps: '步数', stress: '压力',
};

export const displayReadingValue = (reading: { data_type: string; value: unknown; unit?: string | null }) => {
  if (reading.value === null || reading.value === undefined) return '—';
  if (typeof reading.value === 'number') {
    return `${Number.isInteger(reading.value) ? reading.value : reading.value.toFixed(1)}${reading.unit ? ` ${reading.unit}` : ''}`;
  }
  if (Array.isArray(reading.value)) return `${reading.value.length} 条记录`;
  if (typeof reading.value === 'object') {
    const value = reading.value as Record<string, unknown>;
    const systolic = value.systolic ?? value.systolic_pressure;
    const diastolic = value.diastolic ?? value.diastolic_pressure;
    if (systolic !== undefined && diastolic !== undefined) return `${systolic}/${diastolic}${reading.unit ? ` ${reading.unit}` : ''}`;
    return JSON.stringify(reading.value);
  }
  return `${String(reading.value)}${reading.unit ? ` ${reading.unit}` : ''}`;
};
