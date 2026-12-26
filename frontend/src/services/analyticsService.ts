import {
  ChartDataType,
  StatsOverview,
  TimeRange,
  TrendData,
  DistributionData,
  ComparisonData,
  PredictionResult
} from '../types/dataAnalysis';
import api from './api'; // 导入配置好的axios实例

/**
 * 数据分析服务
 *
 * 数据来源（真实后端端点，见 backend/app/api/routers/analytics_router.py）：
 * - GET /api/system/visualization/overview  统计概览（响应键已是 camelCase）
 * - GET /api/analytics/trend                趋势（原始形状 { timestamp, value }）
 * - GET /api/analytics/distribution         分布（原始形状 { category, value }）
 * - GET /api/analytics/comparison           对比（原始形状 { category, currentValue, compareValue }）
 * - GET /api/device-analysis/predict-advanced/{device_id} 高级预测（稀疏数据时返回 400）
 *
 * 注意：本服务不在请求失败时回退到前端模拟数据（原 generateMock* 已删除），
 * 请求失败会向上抛出，由页面渲染错误态。
 * 后端 trend/distribution/comparison 与 get_stats_overview 均已实现真实聚合
 * （backend/app/services/analytics_service.py，不再返回随机模拟值/模拟回退）；
 * 概览中的 rehabilitationRate/patientSatisfaction 因全库无疗效评定与满意度
 * 评价的写入路径，后端如实返回 0 并以 dataAvailable 标记不可用。
 */

// 后端趋势数据原始行形状
interface RawTrendRow {
  timestamp?: string;
  date?: string;
  value: number | string;
}

// 后端分布数据原始行形状
interface RawDistributionRow {
  category?: string;
  name?: string;
  value: number | string;
}

// 后端对比数据原始行形状
interface RawComparisonRow {
  category: string;
  currentValue?: number | string;
  compareValue?: number | string | null;
  currentStart?: string;
  currentEnd?: string;
  compareStart?: string | null;
  compareEnd?: string | null;
  timeZone?: string;
}

// 将后端 timestamp 格式化为图表 x 轴标签
const formatTrendLabel = (timestamp: string, timeRange: TimeRange): string => {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return timestamp;
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', hourCycle: 'h23',
  }).formatToParts(date);
  const part = (type: string) => parts.find(item => item.type === type)?.value ?? '';
  return timeRange === 'year' ? `${part('year')}-${part('month')}`
    : timeRange === 'day' ? `${part('month')}-${part('day')} ${part('hour')}:00`
    : `${part('month')}-${part('day')}`;
};

export interface ClinicalOperations {
  followUps: { key: string; count: number }[];
  followUpCompletion: { completed: number; total: number; excluded: number; value: number | null; note?: string };
  selfReportsByWeek: {
    weekStart: string; completed: number; partial: number; not_done: number;
    medicationTaken: number; medicationSkipped: number;
  }[];
  plans: { key: string; count: number }[];
  deviceUploadsByWeek: { weekStart: string; count: number }[];
  notes: { followUps: string; selfReports: string; plans: string; deviceUploads: string };
}

const toNumber = (value: number | string | undefined): number => {
  const parsed = typeof value === 'number' ? value : parseFloat(String(value ?? ''));
  return isNaN(parsed) ? 0 : parsed;
};

export const analyticsService = {
  /**
   * 获取统计数据概览
   */
  async getStatsOverview(signal?: AbortSignal): Promise<StatsOverview> {
    const response = await api.get(`system/visualization/overview`, { signal });

    if (response.data.status === 'error') {
      throw new Error(response.data.message || '获取统计数据失败');
    }

    if (!response.data.data || Array.isArray(response.data.data) || typeof response.data.data !== "object") throw new Error("统计概览格式异常");
    return response.data.data as StatsOverview;
  },

  /**
   * 获取趋势数据
   * @param dataType 数据类型
   * @param timeRange 时间范围
   */
  async getTrendData(dataType: ChartDataType, timeRange: TimeRange, signal?: AbortSignal): Promise<TrendData[]> {
    const response = await api.get(`analytics/trend`, {
      signal,
      // 后端查询参数为 data_type / time_range
      params: { data_type: dataType, time_range: timeRange }
    });

    if (response.data.status === 'error') {
      throw new Error(response.data.message || '获取趋势数据失败');
    }

    if (!Array.isArray(response.data.data)) throw new Error("图表数据格式异常");
    const rows: RawTrendRow[] = response.data.data;
    return rows.map(row => ({
      date: formatTrendLabel(String(row.timestamp ?? row.date ?? ''), timeRange),
      value: toNumber(row.value)
    }));
  },

  /**
   * 获取分布数据
   * @param dataType 数据类型
   * @param timeRange 时间范围
   */
  async getDistributionData(dataType: ChartDataType, timeRange: TimeRange, signal?: AbortSignal): Promise<DistributionData[]> {
    const response = await api.get(`analytics/distribution`, {
      signal,
      // 后端查询参数为 data_type / time_range
      params: { data_type: dataType, time_range: timeRange }
    });

    if (response.data.status === 'error') {
      throw new Error(response.data.message || '获取分布数据失败');
    }

    if (!Array.isArray(response.data.data)) throw new Error("图表数据格式异常");
    const rows: RawDistributionRow[] = response.data.data;
    return rows.map(row => ({
      name: String(row.name ?? row.category ?? ''),
      value: toNumber(row.value)
    }));
  },

  async getClinicalOperations(signal?: AbortSignal): Promise<ClinicalOperations> {
    const response = await api.get('analytics/clinical-operations', { signal });
    if (response.data.status === 'error') {
      throw new Error(response.data.message || '获取临床记录统计失败');
    }
    const data = response.data.data;
    if (!data?.notes || !data.followUpCompletion || !Array.isArray(data.followUps) || !Array.isArray(data.selfReportsByWeek)
        || !Array.isArray(data.plans) || !Array.isArray(data.deviceUploadsByWeek)) {
      throw new Error('临床记录统计格式异常');
    }
    return data as ClinicalOperations;
  },

  /**
   * 获取对比数据
   * @param dataType 数据类型
   * @param timeRange 时间范围
   * @param compareWith 对比时间段/类别
   */
  async getComparisonData(
    dataType: ChartDataType,
    timeRange: TimeRange,
    compareWith: string, signal?: AbortSignal
  ): Promise<ComparisonData[]> {
    const response = await api.get(`analytics/comparison`, {
      signal,
      // 后端查询参数为 data_type / time_range / compare_with
      params: { data_type: dataType, time_range: timeRange, compare_with: compareWith }
    });

    if (response.data.status === 'error') {
      throw new Error(response.data.message || '获取对比数据失败');
    }

    if (!Array.isArray(response.data.data)) throw new Error("图表数据格式异常");
    const rows: RawComparisonRow[] = response.data.data;
    return rows.map(row => ({
      category: String(row.category ?? ''),
      currentValue: toNumber(row.currentValue),
      compareValue: row.compareValue == null ? null : toNumber(row.compareValue),
      currentStart: row.currentStart,
      currentEnd: row.currentEnd,
      compareStart: row.compareStart,
      compareEnd: row.compareEnd,
      timeZone: row.timeZone,
    }));
  },

  // 注意：后端 /api/analytics 下无导出报表端点（原 GET /analytics/export 已删除），
  // 导出报表为后端能力待建设，不再提供 exportReport 死链方法。

  /**
   * 获取高级预测分析数据
   *
   * 后端在设备数据点过稀时返回 400（错误语义为"数据不足"，见 device_analysis_router），
   * 该错误会原样抛出，由调用方以错误态呈现，不做静默降级。
   *
   * @param deviceId 设备ID
   * @param dataType 数据类型
   * @param days 分析最近多少天的数据
   * @param predictionDays 预测未来多少天的数据
   * @param method 预测方法
   * @param confidenceInterval 是否计算置信区间
   * @param interval 数据聚合间隔
   */
  async getAdvancedPrediction(
    deviceId: string,
    dataType: string,
    days: number = 30,
    predictionDays: number = 7,
    method: 'linear' | 'arima' | 'prophet' | 'ensemble' = 'linear',
    confidenceInterval: boolean = true,
    interval: 'hour' | 'day' | 'week' | 'month' = 'day'
  ): Promise<PredictionResult> {
    const params = new URLSearchParams({
      data_type: dataType,
      days: days.toString(),
      prediction_days: predictionDays.toString(),
      method,
      confidence_interval: confidenceInterval.toString(),
      interval
    });

    const response = await api.get(
      `device-analysis/predict-advanced/${deviceId}`,
      { params }
    );

    if (response.data.status === 'error') {
      throw new Error(response.data.message || '获取预测分析数据失败');
    }

    return response.data as PredictionResult;
  }
};
