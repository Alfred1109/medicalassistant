"""Pure stateless anomaly-detection math rules for device telemetry."""

import statistics
from typing import List, Optional


def z_score_indices(values: List[float], threshold: float = 3.0) -> List[int]:
    """使用Z分数检测异常: Z分数 = (x - 平均值) / 标准差。"""
    if len(values) < 2:
        return []
    mean = statistics.mean(values)
    std = statistics.stdev(values)
    if std == 0:
        return []
    return [i for i, value in enumerate(values) if abs((value - mean) / std) > threshold]


def iqr_indices(values: List[float], factor: float = 1.5) -> List[int]:
    """使用四分位距(IQR)检测异常。"""
    if len(values) < 4:
        return []
    sorted_values = sorted(values)
    q1 = sorted_values[int(len(sorted_values) * 0.25)]
    q3 = sorted_values[int(len(sorted_values) * 0.75)]
    iqr = q3 - q1
    lower_bound = q1 - factor * iqr
    upper_bound = q3 + factor * iqr
    return [i for i, value in enumerate(values) if value < lower_bound or value > upper_bound]


def range_indices(
    values: List[float],
    min_val: Optional[float] = None,
    max_val: Optional[float] = None,
) -> List[int]:
    """使用上下界范围检测异常。"""
    return [
        i for i, value in enumerate(values)
        if (min_val is not None and value < min_val) or (max_val is not None and value > max_val)
    ]
