// 图表颜色
export const CHART_COLORS = ['chart', 'chart-alt', 'chart-third', 'accent', 'danger', 'butter', 'muted', 'ink']
  .map(role => 'var(--rehab-' + role + ')');

// 图表工具函数
export const getColorForKey = (key: string, index: number, colors?: Record<string, string>): string => {
  if (colors && colors[key]) {
    return colors[key];
  }
  return CHART_COLORS[index % CHART_COLORS.length];
};
