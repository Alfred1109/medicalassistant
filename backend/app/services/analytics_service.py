from typing import Dict, List, Any, Optional
from datetime import datetime, timedelta
from pymongo.database import Database

from ..core.followup_semantics import FOLLOWUP_COMPLETION_NOTE, followup_completion
from ..core.patient_access import patient_domain_mode_safe
from ..patients.repository import PATIENTS as CANONICAL_PATIENTS_COLLECTION_NAME
from .device_health_data import SOURCE_AUTOMATED_SIMULATED

# 患者域唯一集合名（legacy 模式：患者统一存于 users 集合，按 role 区分）。
# T66 域感知：legacy 分支仍读此常量（users + role 过滤，口径逐字不变）；
# canonical 分支改读 clinical_patients（集合名取自 patients/repository.py
# 的 PATIENTS 常量，不再散落硬编码）。
PATIENTS_COLLECTION_NAME = "users"

# canonical 域患者聚合的可用性载体：clinical_patients 文档没有 role/is_active，
# status=="active" 对齐 legacy users.is_active 语义（迁移映射 is_active False →
# status "inactive"，见 patients/migration.project_legacy_patient）。
CANONICAL_PATIENT_MATCH = {"status": "active"}


async def observe_patient_domain_state(db) -> str:
    """观察患者域开关（core/patient_access.patient_domain_mode_safe）；读取
    失败或观察到未知状态 fail-safe 降级为 "unknown"，绝不猜测域回退。

    fail-safe unknown 口径已收敛进 patient_domain_mode_safe（redundancy
    review 批次 1，原 analytics/data_export 双份包装合一）；本具名转发保留
    以维持既有导入面（report_scheduler_service 等消费方）。统计聚合是只读
    展示路径，域状态不可用不应 500 阻断页面；但 unknown ≠ legacy——静默回退
    legacy 会把 canonical 患者漏算、把 legacy 停用患者误算，因此 unknown 时
    患者类指标降级为不可用（patientCount=None / 空序列）并由 dataAvailable
    如实标记，非患者指标（医生/设备）照常输出。
    """
    return await patient_domain_mode_safe(db)


class AnalyticsService:
    """数据分析和可视化服务

    诚实数据约定（2026-11-08 修复）：
    - 可用指标均来自真实集合聚合；没有当前数据源的指标返回 None，
      并通过 dataAvailable 标记显式声明不可用，绝不伪装成真实 0 或模拟值；
    - 任何异常如实上抛（由路由层转 500），不再回退模拟数据。
    """

    def __init__(self, db: Database):
        """初始化数据分析服务

        Args:
            db: MongoDB数据库连接
        """
        self.db = db
        # 患者集合来源按域分派，见 _patient_source（legacy: users + role 过滤；
        # canonical: clinical_patients + status=="active"）；doctors 仍属医生域
        # （users 按 role 区分），不在患者读取收敛范围内
        self.doctors_collection = db.users
        self.devices_collection = db.devices

    # 趋势/对比聚合的数据源：data_type -> (集合名, 附加过滤条件)
    # patient 条目是 legacy 域口径（users + role，逐字保留）；canonical 域的
    # patient 聚合源在 get_trend_data/get_comparison_data 内按域分派（T66）；
    # 医生仍来自 users 集合（医生域），设备、康复计划各归唯一集合
    _TREND_SOURCES = {
        "patient": (PATIENTS_COLLECTION_NAME, {"role": "patient"}),
        "doctor": ("users", {"role": "doctor"}),
        "device": ("devices", {}),
        "rehabilitation": ("rehab_plans", {}),
    }

    # 趋势窗口配置：time_range -> (桶数量, 桶单位, $dateToString 格式)
    _TREND_BUCKETS = {
        "day": (24, "hour", "%Y-%m-%dT%H:00:00"),
        "week": (7, "day", "%Y-%m-%d"),
        "month": (30, "day", "%Y-%m-%d"),
        "quarter": (90, "day", "%Y-%m-%d"),
        "year": (12, "month", "%Y-%m"),
    }

    # 分布聚合的数据源：data_type -> (集合名, 过滤条件, 分组字段表达式)
    # 分组字段均为文档真实存在的字段，缺省值在结果中归入"未填写"，不发明业务分类；
    # patient/region 条目为 legacy 域口径，canonical 在 get_distribution_data 内分派
    _DISTRIBUTION_SOURCES = {
        "patient": (PATIENTS_COLLECTION_NAME, {"role": "patient"}, "$demographic_info.gender"),
        "doctor": ("users", {"role": "doctor"}, "$department"),
        "device": ("devices", {}, "$device_type"),
        "rehabilitation": ("rehab_plans", {}, "$status"),
        "region": (PATIENTS_COLLECTION_NAME, {"role": "patient"}, {
            "$ifNull": ["$demographic_info.city", {"$ifNull": ["$demographic_info.region", "$demographic_info.address"]}],
        }),
    }

    # 对比聚合的数据源：data_type -> (集合名, 过滤条件, 类别标签)
    # 对比语义：该实体在当前窗口的"新增数量" vs 对比窗口的"新增数量"；
    # patient 条目为 legacy 域口径，canonical 在 get_comparison_data 内分派
    _COMPARISON_SOURCES = {
        "patient": (PATIENTS_COLLECTION_NAME, {"role": "patient"}, "新增患者"),
        "doctor": ("users", {"role": "doctor"}, "新增医生"),
        "device": ("devices", {}, "新增设备"),
        "rehabilitation": ("rehab_plans", {}, "新增康复计划"),
    }

    # 对比窗口长度：time_range -> 当前统计窗口时长
    _COMPARISON_WINDOW = {
        "day": timedelta(hours=24),
        "week": timedelta(days=7),
        "month": timedelta(days=30),
        "quarter": timedelta(days=90),
        "year": timedelta(days=365),
    }

    # 患者聚合源 legacy 域口径（users + role 过滤，与 _TREND_SOURCES /
    # _DISTRIBUTION_SOURCES / _COMPARISON_SOURCES 的 patient 条目同源）；
    # canonical 域口径见 _patient_source。
    _LEGACY_PATIENT_SOURCE = (PATIENTS_COLLECTION_NAME, {"role": "patient"})

    async def _patient_source(self):
        """患者聚合源按域分派（四处重复分派段的提取，redundancy review 批次 1）。

        返回 (集合名, match 过滤条件)；域状态 unknown 返回 None——消费方不得
        猜测域：统计概览降级为指标不可用（None + dataAvailable 标记），纯列表
        响应返回空序列（无 unknown 通道，属已知限制）。fail-safe unknown 口径
        见 observe_patient_domain_state / patient_domain_mode_safe。
        """
        mode = await observe_patient_domain_state(self.db)
        # domain-dispatch: 迁移完成后可删
        if mode == "canonical":
            return (CANONICAL_PATIENTS_COLLECTION_NAME, CANONICAL_PATIENT_MATCH)
        # domain-dispatch: 迁移完成后可删
        if mode == "legacy":
            return self._LEGACY_PATIENT_SOURCE
        return None

    @classmethod
    def _trend_bucket_starts(cls, time_range: str) -> List[datetime]:
        """按 time_range 计算趋势序列各桶的起始时间（升序，含当前桶）。"""
        count, unit, _fmt = cls._TREND_BUCKETS[time_range]
        now = datetime.utcnow()
        if unit == "hour":
            hour0 = now.replace(minute=0, second=0, microsecond=0)
            return [hour0 - timedelta(hours=count - 1 - i) for i in range(count)]
        if unit == "day":
            day0 = now.replace(hour=0, minute=0, second=0, microsecond=0)
            return [day0 - timedelta(days=count - 1 - i) for i in range(count)]
        # month：自然月对齐
        this_month_index = now.year * 12 + (now.month - 1)
        starts = []
        for i in range(count):
            total = this_month_index - (count - 1 - i)
            year, month0 = divmod(total, 12)
            starts.append(datetime(year, month0 + 1, 1))
        return starts

    async def get_stats_overview(self) -> Dict[str, Any]:
        """获取系统统计数据概览

        所有字段均为真实集合聚合；异常如实上抛（不回退模拟数据）。
        患者类指标按患者域分派聚合源（见下方 T66 注释）；域状态不可观察时
        患者类指标降级为 None 并在 dataAvailable 中标记不可用。

        Returns:
            包含各种统计数据的字典；rehabilitationRate / patientSatisfaction
            当前无真实数据源，恒为 0 并在 dataAvailable 中标记为不可用
        """
        # 计算患者数量（患者聚合源按域分派，T66）：
        # - legacy：users + role=="patient"（原有口径逐字保留）；
        # - canonical：clinical_patients + status=="active"（含无账号患者，
        #   修复 T55 演练实证的 patientCount 少算）。
        # 口径差异声明：legacy created_at = 账号注册时间；canonical 的
        # created_at 对迁移患者继承 legacy 注册时间、对无账号患者
        # （create_from_source）是建档时间——「一周增长率」跨域不可比，
        # 域切换瞬间该指标存在口径漂移（已知限制，T12 审计登记）。
        # 域状态 unknown：不猜测域，患者指标降级为 None 并由 dataAvailable
        # 标记不可用（非患者指标照常聚合，见 observe_patient_domain_state）。
        patient_source = await self._patient_source()
        if patient_source is not None:
            collection_name, match = patient_source
            patient_count = await self.db[collection_name].count_documents(match)
            one_week_ago = datetime.utcnow() - timedelta(days=7)
            previous_patient_count = await self.db[collection_name].count_documents(
                {**match, "created_at": {"$lt": one_week_ago}}
            )
            week_patient_change = ((patient_count - previous_patient_count) / previous_patient_count * 100) if previous_patient_count > 0 else 0
            week_patient_change = round(week_patient_change, 1)
        else:
            # unknown 降级：患者总量如实「不可知」（None）而非 0——0 会断言
            # 「没有患者」，与事实不符；由下方 dataAvailable 降级标记
            patient_count = None
            week_patient_change = None

        # 计算医生数量
        doctor_count = await self.doctors_collection.count_documents({"role": "doctor"})

        # 计算设备数量
        device_count = await self.devices_collection.count_documents({})

        # 计算活跃设备比例
        active_devices = await self.devices_collection.count_documents({"status": "active"})
        active_device_rate = (active_devices / device_count * 100) if device_count > 0 else 0

        result = {
            "patientCount": patient_count,
            "weekPatientChange": week_patient_change,
            "doctorCount": doctor_count,
            "totalDevices": device_count,
            "activeDeviceRate": round(active_device_rate, 1),
            "avgTrainingTime": None,
            # 康复有效率/患者满意度：全库无疗效评定与满意度评价的写入路径，
            # 无真实数据源，如实返回 0 并显式标记不可用（此前为硬编码模拟值 68/92）
            "rehabilitationRate": 0,
            "patientSatisfaction": 0,
            "dataAvailable": {
                "avgTrainingTime": False,
                "rehabilitationRate": False,
                "patientSatisfaction": False,
            },
        }
        if patient_count is None:
            # unknown 降级标记（仅该分支出现；legacy/canonical 成功路径的
            # 响应形状保持与历史版本逐字一致）
            result["dataAvailable"]["patientCount"] = False
            result["dataAvailable"]["weekPatientChange"] = False
        return result

    async def get_trend_data(self, data_type: str, time_range: str) -> List[Dict[str, Any]]:
        """获取趋势数据

        语义：对应实体按 created_at 落库时间的"新增数量"时间序列
        （patient/doctor -> users 按 role，device -> devices，rehabilitation -> rehab_plans）。
        缺少 created_at（或 created_at 非日期类型）的历史文档不计入，桶内无数据补 0。
        未知 data_type / time_range 返回空列表（不伪造序列）；异常如实上抛。

        T66 域分派：data_type=patient 时聚合源按患者域分派（legacy: users +
        role；canonical: clinical_patients + status=="active"，含无账号患者）。
        canonical 患者的 created_at 口径（迁移患者继承注册时间、无账号患者为
        建档时间）与 legacy 注册时间不完全同义，域切换瞬间序列存在口径漂移
        （已知限制，T12 审计登记）。域状态 unknown 不猜测域，返回空序列——
        纯列表响应无 unknown 通道，空序列与"无数据"不可区分属已知限制。

        Args:
            data_type: 数据类型 (patient, doctor, device, rehabilitation)
            time_range: 时间范围 (day, week, month, quarter, year)

        Returns:
            趋势数据列表 [{timestamp, value}, ...]
        """
        source = self._TREND_SOURCES.get(data_type)
        if source is None or time_range not in self._TREND_BUCKETS:
            return []

        collection_name, extra_match = source
        if data_type == "patient":
            patient_source = await self._patient_source()
            if patient_source is None:
                return []
            collection_name, extra_match = patient_source
        _count, _unit, fmt = self._TREND_BUCKETS[time_range]
        starts = self._trend_bucket_starts(time_range)

        pipeline = [
            {"$match": {
                **extra_match,
                # $type: "date" 排除遗留字符串日期，避免 $dateToString 对非日期类型报错
                "created_at": {"$gte": starts[0], "$type": "date"},
            }},
            {"$group": {
                "_id": {"$dateToString": {"format": fmt, "date": "$created_at"}},
                "count": {"$sum": 1},
            }},
        ]
        rows = await self.db[collection_name].aggregate(pipeline).to_list(length=None)
        counts = {row["_id"]: row["count"] for row in rows}

        return [
            {"timestamp": start.isoformat(), "value": counts.get(start.strftime(fmt), 0)}
            for start in starts
        ]

    async def get_distribution_data(self, data_type: str, time_range: str) -> List[Dict[str, Any]]:
        """获取分布数据

        语义：对应实体集合当前总体按真实字段的分组计数（不做时间切片，
        time_range 参数仅为 API 兼容保留）。字段缺失/空值归入"未填写"。
        未知 data_type 返回空列表；异常如实上抛。

        T66 域分派：data_type=patient（含 region）时聚合源按患者域分派
        （legacy: users + role；canonical: clinical_patients +
        status=="active"；demographic_info 经迁移保留同名字段）。域状态
        unknown 不猜测域，返回空序列（已知限制同 get_trend_data）。

        Args:
            data_type: 数据类型 (patient, doctor, device, rehabilitation)
            time_range: 时间范围（仅兼容保留，不影响结果）

        Returns:
            分布数据列表 [{category, value}, ...]，按 value 降序
        """
        source = self._DISTRIBUTION_SOURCES.get(data_type)
        if source is None:
            return []

        collection_name, match, field_expr = source
        if data_type in {"patient", "region"}:
            patient_source = await self._patient_source()
            if patient_source is None:
                return []
            collection_name, match = patient_source
        pipeline = [
            {"$match": match},
            {"$group": {
                "_id": {"$ifNull": [field_expr, None]},
                "value": {"$sum": 1},
            }},
            {"$sort": {"value": -1}},
        ]
        rows = await self.db[collection_name].aggregate(pipeline).to_list(length=None)

        result = []
        for row in rows:
            category = row["_id"]
            if category is None or category == "":
                category = "未填写"
            result.append({"category": category, "value": row["value"]})
        return result

    async def get_comparison_data(self, data_type: str, time_range: str, compare_with: str) -> List[Dict[str, Any]]:
        """获取对比数据

        语义：对应实体在当前窗口（按 time_range）的"新增数量"与对比窗口的
        "新增数量"对比。compare_with=lastPeriod 为紧邻的等长上一窗口，
        lastYear 为一年前的等长窗口，target 无真实目标值数据源返回 null。
        未知 data_type / time_range 返回空列表；未知 compare_with 上抛 ValueError；
        异常如实上抛。

        T66 域分派：data_type=patient 时聚合源按患者域分派（legacy: users +
        role；canonical: clinical_patients + status=="active"）。created_at
        口径差异与域切换瞬间漂移同 get_trend_data（已知限制）。域状态
        unknown 不猜测域，返回空序列（已知限制同 get_trend_data）。

        Args:
            data_type: 数据类型 (patient, doctor, device, rehabilitation)
            time_range: 时间范围 (day, week, month, quarter, year)
            compare_with: 对比对象 (lastPeriod, lastYear, target)

        Returns:
            对比数据列表 [{category, currentValue, compareValue}, ...]
        """
        source = self._COMPARISON_SOURCES.get(data_type)
        if source is None or time_range not in self._COMPARISON_WINDOW:
            return []

        collection_name, extra_match, label = source
        if data_type == "patient":
            patient_source = await self._patient_source()
            if patient_source is None:
                return []
            collection_name, extra_match = patient_source
        window = self._COMPARISON_WINDOW[time_range]
        now = datetime.utcnow()
        current_start = now - window

        current_value = await self.db[collection_name].count_documents(
            {**extra_match, "created_at": {"$gte": current_start, "$type": "date"}}
        )

        if compare_with == "target":
            # 无真实目标值数据源，返回 null 而非伪造目标
            compare_value = None
        else:
            if compare_with == "lastPeriod":
                prev_start, prev_end = current_start - window, current_start
            elif compare_with == "lastYear":
                prev_start, prev_end = current_start - timedelta(days=365), current_start
            else:
                raise ValueError(f"不支持的对比对象: {compare_with}")
            compare_value = await self.db[collection_name].count_documents(
                {**extra_match,
                 "created_at": {"$gte": prev_start, "$lt": prev_end, "$type": "date"}}
            )

        return [{
            "category": label,
            "currentValue": current_value,
            "compareValue": compare_value,
        }]

    async def get_clinical_operations(self) -> Dict[str, Any]:
        """临床记录图：随访状态、近 8 周自报、方案发布状态、设备实际上传。

        随访按已保存状态归类，不在查询时另算逾期。自报沿用医护统计的同一批
        患者自报事件。设备上传按读数入库时间计数，并排除模拟回放。
        """
        followups = await self._followup_status_counts()
        reports = await self._weekly_self_reports()
        plans = await self._plan_publication_counts()
        uploads = await self._weekly_device_uploads(reports["weeks"])
        return {
            "followUps": followups["buckets"],
            "followUpCompletion": followups["completion"],
            "selfReportsByWeek": reports["rows"],
            "plans": plans,
            "deviceUploadsByWeek": uploads,
            "notes": {
                "followUps": FOLLOWUP_COMPLETION_NOTE + " 图中的逾期和失访是记录上已经写入的状态。",
                "selfReports": "按执行时间统计患者自报，不代表已核验训练场次，也不换算分钟。服药只统计带用药记录的自报。",
                "plans": "进行中指已发布且状态为 active；已完成看方案状态；草稿指尚未发布、但已有草案版本。",
                "deviceUploads": "按设备读数的记录时间计数，不含模拟回放。新建设备档案不在这张图里。",
            },
        }

    async def _followup_status_counts(self) -> Dict[str, Any]:
        buckets = {
            "awaiting": ("pending_schedule", "scheduled", "awaiting_fill", "rescheduled", "pending"),
            "in_review": ("in_review",),
            "completed": ("completed", "done", "finished"),
            "overdue": ("overdue",),
            "lost": ("lost",),
            "missed": ("missed",),
            "void": ("canceled", "cancelled", "void"),
        }
        raw: Dict[str, int] = {}
        for status in [item for names in buckets.values() for item in names]:
            raw[status] = await self.db["followup_records"].count_documents(
                {"deleted": {"$ne": True}, "status": status})
        folded = {key: sum(raw[status] for status in names) for key, names in buckets.items()}
        total = await self.db["followup_records"].count_documents({"deleted": {"$ne": True}})
        folded["other"] = max(0, total - sum(folded.values()))
        return {"buckets": [{"key": key, "count": count} for key, count in folded.items()],
                "completion": followup_completion(raw)}

    async def _weekly_self_reports(self) -> Dict[str, Any]:
        weeks = _week_starts()
        start = weeks[0]
        base = {"event_type": "patient_report", "schema_version": 1, "source": "patient_self_report"}
        series = {}
        for status in ("completed", "partial", "not_done"):
            series[status] = await self._daily_counts(
                "rehab_execution_events", {**base, "execution_status": status}, "performed_at", start)
        taken = await self._daily_counts(
            "rehab_execution_events", {**base, "medication_log.status": "taken"}, "performed_at", start)
        skipped = await self._daily_counts(
            "rehab_execution_events", {**base, "medication_log.status": "skipped"}, "performed_at", start)
        rows = []
        for index, week in enumerate(weeks):
            end = weeks[index + 1] if index + 1 < len(weeks) else week + timedelta(days=7)
            def total(day_counts, week=week, end=end):
                return sum(count for day, count in day_counts.items()
                           if week <= datetime.strptime(day, "%Y-%m-%d") < end)
            rows.append({
                "weekStart": week.date().isoformat(),
                "completed": total(series["completed"]),
                "partial": total(series["partial"]),
                "not_done": total(series["not_done"]),
                "medicationTaken": total(taken),
                "medicationSkipped": total(skipped),
            })
        return {"weeks": weeks, "rows": rows}

    async def _plan_publication_counts(self) -> List[Dict[str, Any]]:
        plans = self.db["rehab_plans"]
        visible = {"deleted": {"$ne": True}}
        stopped_statuses = ["cancelled", "canceled", "archived"]
        stopped = await plans.count_documents({**visible, "status": {"$in": stopped_statuses}})
        completed = await plans.count_documents({**visible, "status": "completed"})
        in_progress = await plans.count_documents({
            **visible, "status": "active", "published_version_id": {"$type": "string"}})
        draft = await plans.count_documents({
            **visible,
            "status": {"$nin": ["completed", *stopped_statuses]},
            "published_version_id": {"$not": {"$type": "string"}},
            "active_draft_version_id": {"$type": "string"},
        })
        total = await plans.count_documents(visible)
        unpublished = max(0, total - stopped - completed - in_progress - draft)
        return [
            {"key": "draft", "count": draft},
            {"key": "in_progress", "count": in_progress},
            {"key": "completed", "count": completed},
            {"key": "unpublished", "count": unpublished},
            {"key": "stopped", "count": stopped},
        ]

    async def _weekly_device_uploads(self, weeks: List[datetime]) -> List[Dict[str, Any]]:
        daily = await self._daily_counts("device_data", {
            "metadata.source": {"$ne": SOURCE_AUTOMATED_SIMULATED},
            "metadata.simulated": {"$ne": True},
        }, "timestamp", weeks[0])
        rows = []
        for index, week in enumerate(weeks):
            end = weeks[index + 1] if index + 1 < len(weeks) else week + timedelta(days=7)
            count = sum(value for day, value in daily.items()
                        if week <= datetime.strptime(day, "%Y-%m-%d") < end)
            rows.append({"weekStart": week.date().isoformat(), "count": count})
        return rows

    async def _daily_counts(self, collection: str, match: Dict[str, Any], date_field: str, start: datetime) -> Dict[str, int]:
        rows = await self.db[collection].aggregate([
            {"$match": {**match, date_field: {"$gte": start, "$type": "date"}}},
            {"$group": {"_id": {"$dateToString": {"format": "%Y-%m-%d", "date": f"${date_field}"}}, "count": {"$sum": 1}}},
        ]).to_list(length=None)
        return {row["_id"]: row["count"] for row in rows}


def _week_starts(now: Optional[datetime] = None, weeks: int = 8) -> List[datetime]:
    today = (now or datetime.utcnow()).replace(hour=0, minute=0, second=0, microsecond=0)
    monday = today - timedelta(days=today.weekday())
    return [monday - timedelta(days=7 * (weeks - 1 - index)) for index in range(weeks)]
