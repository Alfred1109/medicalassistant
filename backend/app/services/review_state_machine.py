"""review 状态机收敛（R4-A1，批次 2 第 4 项）。

三份注释复制的 review 实现（clinical/workspace.review_report 原始版、
icf_service.review_assessment、icf_service.review_icf_report）收敛出共同
骨架：备注必填校验、mutation_version CAS、reviewed_snapshot 绑定、
review_history 追加、导出门闩判定。域差异以参数/回调表达：

- 快照构造留回调（snapshot_of）：clinical 的快照含 findings/extracted_values
  /sha256 等域形状，ICF 报告是 payload 深拷贝——状态机不认识内容形状。
- 错误码/文案参数化（conflict_code/conflict_message）：ICF 评估
  ICF_ASSESSMENT_CONFLICT、ICF 报告 ICF_REPORT_CONFLICT、clinical
  REPORT_CONFLICT 各域保留。
- 时间戳与历史事件形状由调用方注入（now / history_event），状态机只负责
  组装 $set、执行 CAS、追加历史与判定导出门闩。

冻结消费方登记（不迁移）：
- clinical/workspace.review_report 是三份实现的**原始版本**，且耦合
  clinical_reports 专属形态（content_revision 门闩、legacy_review 兼容分支、
  _write_report 事务与 _fence_report_access 授权栅栏）。属冻结消费方，
  不迁移本状态机——见 workspace.review_report 处的收敛状态注释。

review_assessment 的简化形态（无 reviewed_snapshot/review_history）通过
不传 snapshot_of/history_event 表达，与原实现字段集逐字一致。
"""
from fastapi import HTTPException

from app.core.review_policy import (
    REVIEW_ACTION as REVIEW_ACTION, append_review_history as append_review_history,
    export_gate as export_gate, matches_version, required_note, review_changes,
    review_event as review_event,
)


def review_note(note):
    try:
        return required_note(note)
    except ValueError as exc:
        raise HTTPException(422, detail={"code": "REVIEW_NOTE_REQUIRED"}) from exc


def check_review_version(expected_version, current_version, *, code, message):
    """提交前版本预检：expected 必须是 int 且等于当前版本，否则 409。"""
    if not matches_version(expected_version, current_version):
        raise review_conflict(code, message)


def review_conflict(code, message):
    return HTTPException(409, detail={"code": code, "message": message})


async def commit_versioned_change(collection, row, *, expected_version, changes,
                                  conflict_error, version_field="mutation_version",
                                  history_field=None, event=None, session=None,
                                  allow_missing_version=False):
    """Single-document CAS shared by review and disposition workflows.

    Each domain owns its states, authorization and operation receipts. Missing legacy
    versions can explicitly opt into zero-compatible missing/null first writes.
    """
    stored = row.get(version_field)
    current = 0 if stored is None else stored
    if not matches_version(expected_version, current):
        raise conflict_error()
    selector = {"_id": row["_id"], version_field: stored if allow_missing_version else expected_version}
    update = {"$set": {**changes, version_field: expected_version + 1}}
    if history_field is not None and event is not None:
        update["$push"] = {history_field: event}
    options = {"session": session} if session is not None else {}
    result = await collection.update_one(selector, update, **options)
    if result.matched_count != 1:
        raise conflict_error()


async def commit_review(collection, row, *, expected_version, accepted, note,
                        actor_id, now, code, message,
                        snapshot_of=None, history_event=None, extra_set=None):
    """CAS mutation_version 提交 review 状态迁移，返回落库的 $set 字段。

    - 统一 $set：review_status（reviewed/rejected）、review_note、reviewer_id、
      reviewed_at、mutation_version+1、updated_at。
    - snapshot_of 回调非 None 时绑定 reviewed_snapshot：通过保存当前内容
      快照、拒绝置 None（审核通过与导出门闩的绑定语义，见 export_gate）。
    - history_event 非 None 时整体替换 review_history 为「旧历史深拷贝 +
      新事件」（调用方经 append_review_history 构造）。
    - extra_set 折入调用方专属字段（保留给未来的域形态差异）。
    - CAS：`{"_id": row["_id"], "mutation_version": expected_version}` 未命中
      即并发已变化，抛 409（code/message 由调用方域决定）。调用方必须已通过
      check_review_version 预检——预检与 CAS 双保险语义与原始实现一致。
    """
    values = review_changes(
        row, expected_version=expected_version, accepted=accepted, note=note, actor_id=actor_id,
        now=now, snapshot_of=snapshot_of, history_event=history_event, extra_set=extra_set)
    await commit_versioned_change(collection, row, expected_version=expected_version,
        changes=values, conflict_error=lambda: review_conflict(code, message))
    return values
