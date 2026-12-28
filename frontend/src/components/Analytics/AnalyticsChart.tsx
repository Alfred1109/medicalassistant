import { CHART_COLORS as COLORS, getColorForKey } from '../common/charts/ChartTypes';
import { useInterface } from '../../interface/InterfaceProvider';
import React from 'react';
import { Box, Typography, CircularProgress } from '@mui/material';
import {
  LineChart, Line, BarChart, Bar, PieChart, Pie, 
  AreaChart, Area, ScatterChart, Scatter, 
  XAxis, YAxis, CartesianGrid, Tooltip, Legend, Cell,
  ResponsiveContainer
} from 'recharts';
import { ChartType } from '../../types/dataAnalysis';

// 默认颜色


// recharts 的 Formatter 签名: (value, name, item, index, payload) => ReactNode
// 这里只使用前两个参数，name 的类型与 recharts 的 NameType (string | number) 保持一致
type TooltipFormatter = (value: any, name: string | number) => string;

interface AnalyticsChartProps {
  title?: string;
  data: any[];
  type: ChartType;
  height?: number;
  countSeries?: boolean;
  loading?: boolean;
  xKey?: string;
  yKeys?: string[];
  colors?: Record<string, string>;
  nameKey?: string;
  valueKey?: string;
  tooltipFormatter?: TooltipFormatter;
}

/**
 * 通用分析图表组件
 * 支持多种图表类型的统一渲染接口
 */
const AnalyticsChart: React.FC<AnalyticsChartProps> = ({
  title,
  data = [],
  type = 'line',
  height = 300,
  countSeries = false,
  loading = false,
  xKey = 'date',
  yKeys = [],
  colors = {},
  nameKey = 'name',
  valueKey = 'value',
  tooltipFormatter
}) => {
  const { label: uiLabel, text } = useInterface();
  // 如果没有指定yKeys，则尝试从第一个数据点中提取
  const getYKeys = (): string[] => {
    if (yKeys.length > 0) return yKeys;
    
    if (data.length === 0) return [];
    
    // 从第一个数据点中找出所有可能的y值键
    const firstItem = data[0];
    const keys = Object.keys(firstItem).filter(key => 
      key !== xKey && 
      typeof firstItem[key] === 'number'
    );
    
    return keys;
  };
  
  const actualYKeys = getYKeys();
  
  // 默认的tooltip格式化函数
  const defaultTooltipFormatter: TooltipFormatter = (value: any) => {
    if (typeof value === 'number') {
      return String(value);
    }
    return value?.toString() || '';
  };
  
  // 渲染加载状态
  if (loading) {
    return (
      <Box 
        sx={{ 
          height, 
          display: 'flex', 
          flexDirection: 'column',
          alignItems: 'center', 
          justifyContent: 'center',
        }}
      >
        <CircularProgress size={40} />
        <Typography variant="body2" color="text.secondary" mt={1}>
          {uiLabel("数据加载中...")}{' '}</Typography>
      </Box>
    );
  }
  
  // 渲染空数据状态
  if (!data || data.length === 0) {
    return (
      <Box 
        sx={{ 
          height, 
          display: 'flex', 
          flexDirection: 'column',
          alignItems: 'center', 
          justifyContent: 'center',
          border: '1px dashed grey',
          borderRadius: 'var(--radius-control)',
          p: 2
        }}
      >
        <Typography variant="subtitle1" gutterBottom>
          {title || uiLabel("图表")}
        </Typography>
        <Typography variant="body2" color="text.secondary" align="center">
          {uiLabel("暂无数据")}{' '}</Typography>
      </Box>
    );
  }
  
  const series = type === 'pie' ? [valueKey] : actualYKeys;
  const axis = type === 'pie' ? nameKey : xKey;
  const color = (key: string, index: number) => colors[key] || (index === 0 ? 'var(--rehab-accent)' : getColorForKey(key, index));
  const readable = (key: string) => key === 'value' ? (countSeries ? text('数量', 'Count') : text('数值', 'Value')) : key;
  const integers = series.every(key => data.every(row => Number.isInteger(row[key])));
  const counts = integers && series.length > 0 && data.every(row => series.every(key => row[key] >= 0));
  const active = data.filter(row => series.some(key => row[key] > 0));
  // Collapse sparse counts only, never discard a zero observation from a measured trend.
  const sparse = counts && (type === 'pie' || countSeries) && active.length <= 1;
  const single = data.length === 1 && series.length > 0 && type !== 'scatter';
  const compact = sparse || single;
  const displayed = single ? data[0] : active[0];
  const tooltipStyle = {
    background: 'var(--rehab-surface)', color: 'var(--rehab-ink)', border: '1px solid var(--rehab-line)',
    borderRadius: 'var(--radius-inset)', fontVariantNumeric: 'tabular-nums', fontSize: '.875rem',
  };
  const tick = { fontSize: 12, fill: 'var(--rehab-muted)' };
  const details = <Box component="details" sx={{ mt: 1 }}>
    <Box component="summary" sx={{ cursor: 'pointer', color: 'primary.main', py: 1.5, typography: 'body2' }}>
      {text('查看数据', 'View values')}
    </Box>
    <Box component="table" sx={{ width: '100%', tableLayout: 'fixed', fontSize: '.875rem',
      '& th, & td': { textAlign: 'right', overflowWrap: 'anywhere', py: .75, borderBottom: 1, borderColor: 'divider' },
      '& th:first-of-type': { textAlign: 'left' } }}>
      <thead><tr><th scope="col">{text('项目', 'Item')}</th>
        {series.map(key => <th scope="col" key={key}>{readable(key)}</th>)}</tr></thead>
      <tbody>{data.map((row, i) => <tr key={i}><th scope="row">{row[axis]}</th>
        {series.map(key => <td key={key}>{row[key] == null ? '—' : tooltipFormatter ? tooltipFormatter(row[key], key) : row[key]}</td>)}
      </tr>)}</tbody>
    </Box>
  </Box>;

  // 根据图表类型渲染不同的图表
  const renderChart = () => {
    switch (type) {
      case 'line':
        return (
          <ResponsiveContainer width="100%" height={height}>
            <LineChart data={data}>
              <CartesianGrid vertical={false} stroke="currentColor" strokeOpacity={0.09} />
              <XAxis dataKey={xKey} tick={tick} tickLine={false} axisLine={false} minTickGap={16} />
              <YAxis tick={tick} tickLine={false} axisLine={false} width={44} allowDecimals={!integers} />
              <Tooltip contentStyle={tooltipStyle} formatter={tooltipFormatter || defaultTooltipFormatter} />
              {actualYKeys.length > 1 && <Legend iconType="circle" iconSize={8} />}
              {actualYKeys.map((key, index) => (
                <Line isAnimationActive={false} name={readable(key)} key={key}
                  type="linear"
                  dataKey={key} 
                  stroke={color(key, index)}
                  strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round"
                  dot={{ r: 3, strokeWidth: 2, fill: 'var(--rehab-surface)' }} activeDot={{ r: 5 }}
                />
              ))}
            </LineChart>
          </ResponsiveContainer>
        );
        
      case 'bar':
        return (
          <ResponsiveContainer width="100%" height={height}>
            <BarChart data={data}>
              <CartesianGrid vertical={false} stroke="currentColor" strokeOpacity={0.09} />
              <XAxis dataKey={xKey} tick={tick} tickLine={false} axisLine={false} minTickGap={16} />
              <YAxis tick={tick} tickLine={false} axisLine={false} width={44} allowDecimals={!integers} />
              <Tooltip contentStyle={tooltipStyle} formatter={tooltipFormatter || defaultTooltipFormatter} />
              {actualYKeys.length > 1 && <Legend iconType="circle" iconSize={8} />}
              {actualYKeys.map((key, index) => (
                <Bar isAnimationActive={false} name={readable(key)} radius={[5,5,0,0]} maxBarSize={36} key={key}
                  dataKey={key} 
                  fill={color(key, index)}
                />
              ))}
            </BarChart>
          </ResponsiveContainer>
        );
        
      case 'area':
        return (
          <ResponsiveContainer width="100%" height={height}>
            <AreaChart data={data}>
              <CartesianGrid vertical={false} stroke="currentColor" strokeOpacity={0.09} />
              <XAxis dataKey={xKey} tick={tick} tickLine={false} axisLine={false} minTickGap={16} />
              <YAxis tick={tick} tickLine={false} axisLine={false} width={44} allowDecimals={!integers} />
              <Tooltip contentStyle={tooltipStyle} formatter={tooltipFormatter || defaultTooltipFormatter} />
              {actualYKeys.length > 1 && <Legend iconType="circle" iconSize={8} />}
              {actualYKeys.map((key, index) => (
                <Area isAnimationActive={false} name={readable(key)} key={key}
                  type="linear"
                  dataKey={key} 
                  stroke={color(key, index)}
                  fill={color(key, index)} fillOpacity={0.14}
                />
              ))}
            </AreaChart>
          </ResponsiveContainer>
        );
        
      case 'pie':
        return (
          <ResponsiveContainer width="100%" height={height}>
            <PieChart>
              <Pie
                data={data}
                cx="50%"
                cy="50%"
                labelLine={false} innerRadius="52%" isAnimationActive={false}
                outerRadius="78%"
                fill="var(--rehab-chart-alt)"
                dataKey={valueKey}
                nameKey={nameKey}
              >
                {data.map((entry, index) => (
                  <Cell 
                    key={`cell-${index}`} 
                    fill={entry.color || (index === 0 ? 'var(--rehab-accent)' : COLORS[index % COLORS.length])}
                  />
                ))}
              </Pie>
              <Tooltip contentStyle={tooltipStyle} formatter={tooltipFormatter || defaultTooltipFormatter} />
              <Legend iconType="circle" iconSize={8} />
            </PieChart>
          </ResponsiveContainer>
        );
        
      case 'scatter':
        return (
          <ResponsiveContainer width="100%" height={height}>
            <ScatterChart>
              <CartesianGrid stroke="currentColor" strokeOpacity={0.09} />
              <XAxis type="number" dataKey={xKey} name={xKey} />
              <YAxis dataKey={actualYKeys[0]} name={actualYKeys[0]} />
              <Tooltip contentStyle={tooltipStyle} cursor={{ strokeDasharray: '3 3' }} formatter={tooltipFormatter || defaultTooltipFormatter} />
              {actualYKeys.length > 1 && <Legend iconType="circle" iconSize={8} />}
              {actualYKeys.map((key, index) => (
                <Scatter 
                  key={key} 
                  name={key} 
                  data={data} 
                  fill={color(key, index)}
                />
              ))}
            </ScatterChart>
          </ResponsiveContainer>
        );
        
      default:
        return (
          <Box 
            sx={{ 
              height,
              display: 'flex', 
              alignItems: 'center', 
              justifyContent: 'center',
              border: '1px dashed grey',
              borderRadius: 'var(--radius-control)',
              p: 2
            }}
          >
            <Typography variant="body2" color="text.secondary">
              {uiLabel("不支持的图表类型:")}{' '}{type}
            </Typography>
          </Box>
        );
    }
  };
  
  return (
    <Box sx={{
      // Keep inactive tooltips measurable without retaining desktop offsets after resize.
      '& .recharts-tooltip-wrapper[style*="visibility: hidden"]': { transform: 'none !important' }
    }}>
      {title && (
        <Typography variant="subtitle1" gutterBottom align="center">
          {title}
        </Typography>
      )}
      {compact ? <Box sx={{ px: 2, py: 1.5, bgcolor: 'action.hover', borderRadius: 'var(--radius-inset)', overflowWrap: 'anywhere' }}>
        {displayed ? <>
          <Typography variant="body2" color="text.secondary">{displayed[axis]}</Typography>
          <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 2 }}>
            {series.map(key => <Box key={key}>
              <Typography sx={{ fontSize: '1.75rem', fontWeight: 700, color: 'primary.main', fontVariantNumeric: 'tabular-nums' }}>
                {displayed[key] == null ? '—' : tooltipFormatter ? tooltipFormatter(displayed[key], key) : displayed[key]}
              </Typography>
              {type !== 'pie' && <Typography variant="body2">{readable(key)}</Typography>}
            </Box>)}
          </Box>
        </> : <Typography>{text('各项计数均为 0', 'All counts are zero')}</Typography>}
      </Box> : renderChart()}
      {type !== 'scatter' && !single && details}
    </Box>
  );
};

export default AnalyticsChart; 