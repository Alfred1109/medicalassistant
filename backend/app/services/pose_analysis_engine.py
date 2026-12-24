"""Computer-vision pose extraction and rehabilitation posture evaluation engine.

Uses OpenCV for frame sampling and MediaPipe PoseLandmarker (33 keypoints)
to compute joint range-of-motion (ROM) metrics, framing quality checks, and
rule-based posture adequacy assessments for clinician-assisted review.
"""
from __future__ import annotations

import math
import os
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import cv2
import mediapipe as mp
import numpy as np
from mediapipe.tasks import python as mp_python
from mediapipe.tasks.python import vision as mp_vision

DEFAULT_MODEL_PATH = Path(__file__).resolve().parents[2] / "data" / "models" / "pose_landmarker_lite.task"
MIN_VISIBILITY = 0.5
SAMPLE_FPS = 4.0
MAX_SAMPLED_FRAMES = 90
DISCLAIMER = "AI 骨架预审仅作辅助参考，不能替代医护人员专业评估与人工核验。"

# MediaPipe Pose 33-landmark indices
LM_NOSE = 0
LM_LEFT_SHOULDER = 11
LM_RIGHT_SHOULDER = 12
LM_LEFT_ELBOW = 13
LM_RIGHT_ELBOW = 14
LM_LEFT_WRIST = 15
LM_RIGHT_WRIST = 16
LM_LEFT_HIP = 23
LM_RIGHT_HIP = 24
LM_LEFT_KNEE = 25
LM_RIGHT_KNEE = 26
LM_LEFT_ANKLE = 27
LM_RIGHT_ANKLE = 28

JOINT_TRIPLETS: Dict[str, Tuple[int, int, int]] = {
    "left_elbow": (LM_LEFT_SHOULDER, LM_LEFT_ELBOW, LM_LEFT_WRIST),
    "right_elbow": (LM_RIGHT_SHOULDER, LM_RIGHT_ELBOW, LM_RIGHT_WRIST),
    "left_shoulder": (LM_LEFT_HIP, LM_LEFT_SHOULDER, LM_LEFT_ELBOW),
    "right_shoulder": (LM_RIGHT_HIP, LM_RIGHT_SHOULDER, LM_RIGHT_ELBOW),
    "left_knee": (LM_LEFT_HIP, LM_LEFT_KNEE, LM_LEFT_ANKLE),
    "right_knee": (LM_RIGHT_HIP, LM_RIGHT_KNEE, LM_RIGHT_ANKLE),
    "left_hip": (LM_LEFT_SHOULDER, LM_LEFT_HIP, LM_LEFT_KNEE),
    "right_hip": (LM_RIGHT_SHOULDER, LM_RIGHT_HIP, LM_RIGHT_KNEE),
}

JOINT_LABELS_ZH: Dict[str, str] = {
    "left_elbow": "左肘关节",
    "right_elbow": "右肘关节",
    "left_shoulder": "左肩关节",
    "right_shoulder": "右肩关节",
    "left_knee": "左膝关节",
    "right_knee": "右膝关节",
    "left_hip": "左髋关节",
    "right_hip": "右髋关节",
    "trunk_lean": "躯干前倾角",
}


@dataclass(frozen=True)
class ExerciseRule:
    rule_id: str
    label: str
    keywords: Tuple[str, ...]
    joints: Tuple[str, ...]
    mode: str  # "max_angle", "min_angle", "rom_only", "max_lean"
    adequate_threshold: float
    partial_threshold: float
    min_rom: float = 15.0


EXERCISE_RULES: Tuple[ExerciseRule, ...] = (
    ExerciseRule(
        rule_id="shoulder_elevation",
        label="肩部抬举/外展",
        keywords=("肩", "抬臂", "举臂", "上举", "外展", "手臂", "上肢", "shoulder", "arm raise", "abduction"),
        joints=("left_shoulder", "right_shoulder"),
        mode="max_angle",
        adequate_threshold=120.0,
        partial_threshold=85.0,
        min_rom=20.0,
    ),
    ExerciseRule(
        rule_id="elbow_flexion",
        label="肘关节屈伸",
        keywords=("肘", "弯举", "屈肘", "伸肘", "elbow", "bicep", "curl"),
        joints=("left_elbow", "right_elbow"),
        mode="min_angle",
        adequate_threshold=70.0,
        partial_threshold=105.0,
        min_rom=30.0,
    ),
    ExerciseRule(
        rule_id="knee_squat",
        label="下肢屈膝/深蹲",
        keywords=("蹲", "屈膝", "膝", "下蹲", "弓步", "squat", "knee", "lunge"),
        joints=("left_knee", "right_knee"),
        mode="min_angle",
        adequate_threshold=115.0,
        partial_threshold=140.0,
        min_rom=20.0,
    ),
    ExerciseRule(
        rule_id="hip_flexion",
        label="髋关节屈曲/抬腿",
        keywords=("抬腿", "髋", "提膝", "直腿", "下肢", "hip", "leg raise"),
        joints=("left_hip", "right_hip"),
        mode="min_angle",
        adequate_threshold=115.0,
        partial_threshold=140.0,
        min_rom=18.0,
    ),
    ExerciseRule(
        rule_id="trunk_stability",
        label="核心稳定/躯干控制",
        keywords=("核心", "平衡", "站立", "桥", "平板", "腰", "core", "plank", "balance", "trunk"),
        joints=("trunk_lean",),
        mode="max_lean",
        adequate_threshold=25.0,
        partial_threshold=40.0,
        min_rom=0.0,
    ),
)


def resolve_model_path(model_path: Optional[str | Path] = None) -> Path:
    if model_path:
        return Path(model_path)
    env_path = os.environ.get("POSE_MODEL_PATH")
    if env_path:
        return Path(env_path)
    return DEFAULT_MODEL_PATH


def calculate_angle_2d(a: Tuple[float, float], b: Tuple[float, float], c: Tuple[float, float]) -> float:
    """Return the interior angle ABC in degrees [0, 180]."""
    ba = (a[0] - b[0], a[1] - b[1])
    bc = (c[0] - b[0], c[1] - b[1])
    mag_ba = math.hypot(*ba)
    mag_bc = math.hypot(*bc)
    if mag_ba < 1e-6 or mag_bc < 1e-6:
        return 0.0
    cos_theta = (ba[0] * bc[0] + ba[1] * bc[1]) / (mag_ba * mag_bc)
    cos_theta = max(-1.0, min(1.0, cos_theta))
    return round(math.degrees(math.acos(cos_theta)), 1)


def _landmark_visible(lm: Any, min_visibility: float = MIN_VISIBILITY) -> bool:
    vis = getattr(lm, "visibility", 1.0)
    return vis is None or float(vis) >= min_visibility


def extract_frame_angles(landmarks: List[Any], width: int, height: int) -> Dict[str, float]:
    """Compute pixel-aspect-corrected joint angles from 33 MediaPipe landmarks."""
    if len(landmarks) < 29 or width <= 0 or height <= 0:
        return {}

    def pt(idx: int) -> Tuple[float, float]:
        lm = landmarks[idx]
        return (float(lm.x) * width, float(lm.y) * height)

    angles: Dict[str, float] = {}
    for joint_name, (i_a, i_b, i_c) in JOINT_TRIPLETS.items():
        if _landmark_visible(landmarks[i_a]) and _landmark_visible(landmarks[i_b]) and _landmark_visible(landmarks[i_c]):
            angles[joint_name] = calculate_angle_2d(pt(i_a), pt(i_b), pt(i_c))

    if all(_landmark_visible(landmarks[idx]) for idx in (LM_LEFT_SHOULDER, LM_RIGHT_SHOULDER, LM_LEFT_HIP, LM_RIGHT_HIP)):
        ls, rs = pt(LM_LEFT_SHOULDER), pt(LM_RIGHT_SHOULDER)
        lh, rh = pt(LM_LEFT_HIP), pt(LM_RIGHT_HIP)
        shoulder_mid = ((ls[0] + rs[0]) / 2.0, (ls[1] + rs[1]) / 2.0)
        hip_mid = ((lh[0] + rh[0]) / 2.0, (lh[1] + rh[1]) / 2.0)
        dx = shoulder_mid[0] - hip_mid[0]
        dy = hip_mid[1] - shoulder_mid[1]  # image y points downward
        if math.hypot(dx, dy) > 1e-6:
            lean = math.degrees(math.atan2(abs(dx), max(1e-6, dy)))
            angles["trunk_lean"] = round(min(90.0, max(0.0, lean)), 1)

    return angles


def motion_cycles(points):
    """Count complete excursions, not prescribed repetitions. Skip sparse/noisy tracks."""
    if len(points) < 5 or any(b[1] - a[1] > 0.6 for a, b in zip(points, points[1:])):
        return None
    low, high = np.percentile([p[0] for p in points], [10, 90])
    if high - low < 20:
        return None
    margin = (high - low) * 0.2
    side = 0
    crossings = 0
    for angle, _ in points:
        current = -1 if angle <= low + margin else 1 if angle >= high - margin else 0
        if current and current != side:
            if side:
                crossings += 1
            side = current
    return crossings // 2 if crossings >= 2 else None


def summarize_joint_rom(frame_records: List[Dict[str, Any]]) -> Dict[str, Dict[str, Any]]:
    """Aggregate min, max, range, and peak timestamp for each joint across sampled frames."""
    series: Dict[str, List[Tuple[float, float]]] = {}
    for rec in frame_records:
        ts = float(rec.get("timestamp_sec", 0.0))
        for joint, angle in (rec.get("angles") or {}).items():
            series.setdefault(joint, []).append((angle, ts))

    summary: Dict[str, Dict[str, Any]] = {}
    for joint, points in series.items():
        values = [p[0] for p in points]
        min_val, min_ts = min(points, key=lambda p: p[0])
        max_val, max_ts = max(points, key=lambda p: p[0])
        summary[joint] = {
            "motion_cycles": motion_cycles(points) if joint != "trunk_lean" else None,
            "label": JOINT_LABELS_ZH.get(joint, joint),
            "min_deg": round(min_val, 1),
            "max_deg": round(max_val, 1),
            "range_deg": round(max_val - min_val, 1),
            "mean_deg": round(sum(values) / len(values), 1),
            "min_at_sec": round(min_ts, 2),
            "max_at_sec": round(max_ts, 2),
            "samples": len(values),
        }
    return summary


def paired_angle_gaps(records: List[Dict[str, Any]]) -> Dict[str, Dict[str, Any]]:
    """Compare only simultaneous 2D observations. Not a symmetry grade."""
    gaps = {}
    for joint in ("shoulder", "elbow", "hip", "knee"):
        left, right = f"left_{joint}", f"right_{joint}"
        differences = []
        for record in records:
            angles = record["angles"]
            if left in angles and right in angles:
                differences.append(abs(angles[left] - angles[right]))
        if len(differences) >= 3:
            gaps[joint] = {
                "samples": len(differences),
                "mean_abs_deg": round(sum(differences) / len(differences), 1),
            }
    return gaps


def assess_video_quality(
    sampled_frames: int,
    detected_frames: int,
    upper_visible_frames: int,
    lower_visible_frames: int,
) -> Dict[str, Any]:
    detection_rate = round(detected_frames / sampled_frames, 3) if sampled_frames > 0 else 0.0
    upper_rate = round(upper_visible_frames / sampled_frames, 3) if sampled_frames > 0 else 0.0
    lower_rate = round(lower_visible_frames / sampled_frames, 3) if sampled_frames > 0 else 0.0

    warnings: List[str] = []
    if sampled_frames == 0:
        warnings.append("未能从视频中读取有效画面，请检查视频格式或重新录制。")
    elif detected_frames < 3 or detection_rate < 0.3:
        warnings.append("未稳定检测到人体骨架，请确保人物居中、光线充足且无明显遮挡。")
    else:
        if upper_rate < 0.3:
            warnings.append("上肢/肩部关键点可见率较低，可能影响上肢动作评估。")
        if lower_rate < 0.3:
            warnings.append("下肢/膝踝关键点可见率较低，建议全身入镜以便评估下肢动作。")

    return {
        "person_detected": detected_frames >= 3 and detection_rate >= 0.3,
        "full_body_visible": upper_rate >= 0.4 and lower_rate >= 0.4,
        "detection_rate": detection_rate,
        "upper_body_rate": upper_rate,
        "lower_body_rate": lower_rate,
        "warnings": warnings,
    }


def select_exercise_rule(exercise_name: str = "", body_part: str = "") -> Optional[ExerciseRule]:
    haystack = f"{exercise_name} {body_part}".lower()
    for rule in EXERCISE_RULES:
        if any(kw in haystack for kw in rule.keywords):
            return rule
    return None


def evaluate_pose_from_metrics(
    joint_rom: Dict[str, Dict[str, Any]],
    quality: Dict[str, Any],
    exercise_name: str = "",
    body_part: str = "",
    reference_profile: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Evaluate posture adequacy from extracted ROM metrics and video quality."""
    if not quality.get("person_detected"):
        return {
            "assessment": "unverified_quality",
            "score": 0,
            "rule_id": "quality_gate",
            "rule_label": "画面质量校验",
            "summary": "视频中未稳定识别到人体骨架，暂无法评估动作是否到位，建议重新拍摄全身清晰视频。",
            "key_findings": list(quality.get("warnings") or []),
            "disclaimer": DISCLAIMER,
        }

    if reference_profile and reference_profile.get("valid"):
        ref_eval = evaluate_pose_against_reference(
            joint_rom, quality, reference_profile, exercise_name=exercise_name, body_part=body_part
        )
        if ref_eval is not None:
            return ref_eval

    rule = select_exercise_rule(exercise_name, body_part)
    if rule is None:
        return _evaluate_general_mobility(joint_rom, quality)

    available = [(j, joint_rom[j]) for j in rule.joints if j in joint_rom]
    if not available:
        return {
            "assessment": "unverified_quality",
            "score": 25,
            "rule_id": rule.rule_id,
            "rule_label": rule.label,
            "summary": f"未能清晰识别「{rule.label}」所需的关键关节，请调整拍摄机位确保目标部位入镜。",
            "key_findings": list(quality.get("warnings") or []),
            "disclaimer": DISCLAIMER,
        }

    findings: List[str] = []
    if rule.mode == "max_angle":
        best_joint, metrics = max(available, key=lambda item: item[1]["max_deg"])
        peak = metrics["max_deg"]
        rom = metrics["range_deg"]
        findings.append(
            f"{metrics['label']}最大角度 {peak}°（动作幅度 {rom}°，峰值出现在 {metrics['max_at_sec']}s）"
        )
        if peak >= rule.adequate_threshold and rom >= rule.min_rom:
            assessment = "adequate"
            score = min(98, int(80 + (peak - rule.adequate_threshold) * 0.4))
            summary = f"「{rule.label}」动作幅度基本到位：{metrics['label']}最大达到 {peak}°（参考 ≥{rule.adequate_threshold:.0f}°）。"
        elif peak >= rule.partial_threshold:
            assessment = "partial"
            score = 65
            summary = f"「{rule.label}」部分到位：{metrics['label']}最大 {peak}°，尚未达到参考幅度 {rule.adequate_threshold:.0f}°。"
        else:
            assessment = "inadequate"
            score = 40
            summary = f"「{rule.label}」动作幅度偏小：{metrics['label']}仅达到 {peak}°，建议进一步核实或指导提升幅度。"
    elif rule.mode == "min_angle":
        best_joint, metrics = min(available, key=lambda item: item[1]["min_deg"])
        trough = metrics["min_deg"]
        rom = metrics["range_deg"]
        findings.append(
            f"{metrics['label']}最小屈曲角 {trough}°（活动幅度 {rom}°，峰值出现在 {metrics['min_at_sec']}s）"
        )
        if trough <= rule.adequate_threshold and rom >= rule.min_rom:
            assessment = "adequate"
            score = min(98, int(82 + (rule.adequate_threshold - trough) * 0.3))
            summary = f"「{rule.label}」动作幅度基本到位：{metrics['label']}屈曲至 {trough}°（参考 ≤{rule.adequate_threshold:.0f}°）。"
        elif trough <= rule.partial_threshold:
            assessment = "partial"
            score = 65
            summary = f"「{rule.label}」部分到位：{metrics['label']}最小角度 {trough}°，距目标幅度 ≤{rule.adequate_threshold:.0f}° 仍有空间。"
        else:
            assessment = "inadequate"
            score = 42
            summary = f"「{rule.label}」屈曲幅度不足：{metrics['label']}最小仅 {trough}°，建议医护重点复核。"
    else:  # max_lean
        _, metrics = max(available, key=lambda item: item[1]["max_deg"])
        lean = metrics["max_deg"]
        findings.append(f"{metrics['label']}最大偏移 {lean}°（平均 {metrics['mean_deg']}°）")
        if lean <= rule.adequate_threshold:
            assessment = "adequate"
            score = 88
            summary = f"「{rule.label}」躯干控制较稳定，最大前倾/偏移 {lean}°（参考 ≤{rule.adequate_threshold:.0f}°）。"
        elif lean <= rule.partial_threshold:
            assessment = "partial"
            score = 65
            summary = f"「{rule.label}」存在一定躯干代偿（最大偏移 {lean}°），建议核实核心发力情况。"
        else:
            assessment = "inadequate"
            score = 40
            summary = f"「{rule.label}」躯干偏移较大（{lean}°），提示姿势稳定性不足。"

    if "trunk_lean" in joint_rom and rule.mode != "max_lean":
        trunk = joint_rom["trunk_lean"]
        findings.append(f"躯干前倾最大 {trunk['max_deg']}°（平均 {trunk['mean_deg']}°）")
        if trunk["max_deg"] > 30.0:
            findings.append("提示：动作过程中存在明显躯干代偿前倾，建议关注发力姿势。")

    findings.extend(quality.get("warnings") or [])
    return {
        "assessment": assessment,
        "score": score,
        "rule_id": rule.rule_id,
        "rule_label": rule.label,
        "summary": summary,
        "key_findings": findings,
        "disclaimer": DISCLAIMER,
    }


def build_reference_profile(analysis_result: Dict[str, Any]) -> Dict[str, Any]:
    """Build a reusable reference ROM profile from a demonstration video analysis."""
    quality = analysis_result.get("quality") or {}
    joint_rom = analysis_result.get("joint_rom") or {}
    person_detected = bool(quality.get("person_detected"))

    mobility = [
        (joint, metrics)
        for joint, metrics in joint_rom.items()
        if joint != "trunk_lean" and float(metrics.get("range_deg", 0.0)) >= 15.0
    ]
    mobility.sort(key=lambda item: float(item[1].get("range_deg", 0.0)), reverse=True)
    primary_joints = [joint for joint, _ in mobility[:4]]

    return {
        "valid": person_detected and len(primary_joints) > 0,
        "primary_joints": primary_joints,
        "joint_rom": {j: joint_rom[j] for j in primary_joints if j in joint_rom},
        "trunk_lean": joint_rom.get("trunk_lean"),
        "quality": quality,
        "video_meta": analysis_result.get("video_meta"),
    }


def evaluate_pose_against_reference(
    patient_rom: Dict[str, Dict[str, Any]],
    patient_quality: Dict[str, Any],
    reference_profile: Dict[str, Any],
    *,
    exercise_name: str = "",
    body_part: str = "",
) -> Optional[Dict[str, Any]]:
    """Compare patient joint ROM against an extracted demonstration skeleton profile.

    Returns None when the reference profile cannot be matched (caller falls back to rules).
    """
    if not reference_profile.get("valid"):
        return None
    ref_joints = reference_profile.get("joint_rom") or {}
    primary = [j for j in (reference_profile.get("primary_joints") or []) if j in ref_joints and j in patient_rom]
    if not primary:
        return None

    weighted_sum = 0.0
    total_weight = 0.0
    findings: List[str] = []
    comparisons: List[Tuple[str, float, float, float]] = []

    for joint in primary:
        ref_m = ref_joints[joint]
        pat_m = patient_rom[joint]
        ref_range = max(15.0, float(ref_m.get("range_deg", 0.0)))
        pat_range = float(pat_m.get("range_deg", 0.0))
        ratio = pat_range / ref_range
        weight = ref_range
        weighted_sum += min(1.15, ratio) * weight
        total_weight += weight
        pct = int(round(ratio * 100))
        label = pat_m.get("label") or ref_m.get("label") or joint
        comparisons.append((label, pat_range, ref_range, ratio))
        findings.append(
            f"对比示范视频，{label}活动幅度 {pat_range:.1f}°（示范 {ref_range:.1f}°，达标率 {pct}%）"
        )

    if total_weight <= 0:
        return None

    overall_ratio = weighted_sum / total_weight
    lead_label, lead_pat, lead_ref, lead_ratio = comparisons[0]
    lead_pct = int(round(lead_ratio * 100))

    ref_trunk = reference_profile.get("trunk_lean")
    pat_trunk = patient_rom.get("trunk_lean")
    if ref_trunk and pat_trunk:
        excess_lean = float(pat_trunk.get("max_deg", 0.0)) - float(ref_trunk.get("max_deg", 0.0))
        if excess_lean > 15.0:
            findings.append(
                f"提示：躯干前倾最大 {pat_trunk['max_deg']}°，较示范视频（{ref_trunk['max_deg']}°）多出 {excess_lean:.1f}°，注意保持躯干稳定。"
            )

    findings.extend(patient_quality.get("warnings") or [])

    if overall_ratio >= 0.85:
        assessment = "adequate"
        score = min(98, int(82 + (overall_ratio - 0.85) * 50))
        summary = f"对比示范视频，动作幅度基本到位：{lead_label}活动幅度 {lead_pat:.1f}°（示范 {lead_ref:.1f}°，达标率 {lead_pct}%）。"
    elif overall_ratio >= 0.60:
        assessment = "partial"
        score = int(58 + (overall_ratio - 0.60) * 80)
        summary = f"对比示范视频，动作部分到位：{lead_label}活动幅度 {lead_pat:.1f}°（示范 {lead_ref:.1f}°，达标率 {lead_pct}%），仍有提升空间。"
    else:
        assessment = "inadequate"
        score = max(25, int(30 + overall_ratio * 45))
        summary = f"对比示范视频，动作幅度偏小：{lead_label}仅完成 {lead_pat:.1f}°（示范 {lead_ref:.1f}°，达标率 {lead_pct}%），建议医护重点复核。"

    return {
        "assessment": assessment,
        "score": score,
        "rule_id": "reference_video_rom",
        "rule_label": "示范视频骨架对比",
        "summary": summary,
        "key_findings": findings,
        "disclaimer": DISCLAIMER,
    }


def _evaluate_general_mobility(joint_rom: Dict[str, Dict[str, Any]], quality: Dict[str, Any]) -> Dict[str, Any]:
    mobility_joints = {k: v for k, v in joint_rom.items() if k != "trunk_lean"}
    if not mobility_joints:
        return {
            "assessment": "unverified_quality",
            "score": 30,
            "rule_id": "general_mobility",
            "rule_label": "通用动作活动度",
            "summary": "已检测到人体轮廓，但四肢关节角度样本不足，建议完整拍摄动作过程。",
            "key_findings": list(quality.get("warnings") or []),
            "disclaimer": DISCLAIMER,
        }

    most_active_key, most_active = max(mobility_joints.items(), key=lambda item: item[1]["range_deg"])
    max_range = most_active["range_deg"]
    findings = [
        f"主要活动关节为{most_active['label']}，角度变化 {most_active['min_deg']}°–{most_active['max_deg']}°（幅度 {max_range}°）"
    ]
    findings.extend(quality.get("warnings") or [])

    if max_range >= 25.0:
        return {
            "assessment": "adequate",
            "score": min(92, int(75 + max_range * 0.25)),
            "rule_id": "general_mobility",
            "rule_label": "通用动作活动度",
            "summary": f"检测到明确训练动作（{most_active['label']}活动幅度 {max_range}°），骨架连续性良好。",
            "key_findings": findings,
            "disclaimer": DISCLAIMER,
        }
    return {
        "assessment": "partial",
        "score": 55,
        "rule_id": "general_mobility",
        "rule_label": "通用动作活动度",
        "summary": f"检测到人体骨架，但各关节活动幅度较小（最大 {max_range}°），请人工核实动作是否完成。",
        "key_findings": findings,
        "disclaimer": DISCLAIMER,
    }


def analyze_video_file(
    video_path: str | Path,
    *,
    exercise_name: str = "",
    body_part: str = "",
    model_path: Optional[str | Path] = None,
    sample_fps: float = SAMPLE_FPS,
    max_frames: int = MAX_SAMPLED_FRAMES,
) -> Dict[str, Any]:
    """Synchronously extract skeleton keypoints from a video file and evaluate posture."""
    path = Path(video_path)
    if not path.is_file():
        raise FileNotFoundError(f"Video file not found: {path}")

    resolved_model = resolve_model_path(model_path)
    if not resolved_model.is_file():
        raise FileNotFoundError(f"PoseLandmarker model not found: {resolved_model}")

    cap = cv2.VideoCapture(str(path))
    if not cap.isOpened():
        raise ValueError(f"Unable to open video file: {path.name}")

    try:
        native_fps = float(cap.get(cv2.CAP_PROP_FPS) or 0.0)
        if native_fps <= 0 or math.isnan(native_fps):
            native_fps = 25.0
        total_frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
        width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH) or 0)
        height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT) or 0)
        frame_step = max(1, int(round(native_fps / max(0.5, sample_fps))))

        options = mp_vision.PoseLandmarkerOptions(
            base_options=mp_python.BaseOptions(model_asset_path=str(resolved_model)),
            running_mode=mp_vision.RunningMode.IMAGE,
            num_poses=1,
            min_pose_detection_confidence=0.5,
            min_pose_presence_confidence=0.5,
            min_tracking_confidence=0.5,
        )

        frame_records: List[Dict[str, Any]] = []
        sampled_frames = 0
        detected_frames = 0
        upper_visible_frames = 0
        lower_visible_frames = 0
        preview = None
        frame_idx = 0

        with mp_vision.PoseLandmarker.create_from_options(options) as landmarker:
            while sampled_frames < max_frames:
                ok, frame_bgr = cap.read()
                if not ok:
                    break
                if frame_idx % frame_step != 0:
                    frame_idx += 1
                    continue

                if width <= 0 or height <= 0:
                    height, width = frame_bgr.shape[:2]

                sampled_frames += 1
                timestamp_sec = frame_idx / native_fps
                frame_rgb = cv2.cvtColor(frame_bgr, cv2.COLOR_BGR2RGB)
                mp_image = mp.Image(image_format=mp.ImageFormat.SRGB, data=frame_rgb)
                result = landmarker.detect(mp_image)

                if result.pose_landmarks:
                    landmarks = result.pose_landmarks[0]
                    detected_frames += 1
                    if any(_landmark_visible(landmarks[i]) for i in (LM_LEFT_SHOULDER, LM_RIGHT_SHOULDER)):
                        upper_visible_frames += 1
                    if any(_landmark_visible(landmarks[i]) for i in (LM_LEFT_KNEE, LM_RIGHT_KNEE, LM_LEFT_ANKLE, LM_RIGHT_ANKLE)):
                        lower_visible_frames += 1
                    angles = extract_frame_angles(landmarks, width, height)
                    if angles:
                        points = {str(i): [round(landmarks[i].x, 5), round(landmarks[i].y, 5)]
                                  for i in (*range(11, 17), *range(23, 29))
                                  if _landmark_visible(landmarks[i])
                                  and 0 <= landmarks[i].x <= 1 and 0 <= landmarks[i].y <= 1}
                        if len(points) >= 3 and (not preview or len(points) > len(preview["points"])):
                            preview = {"frame": frame_idx, "points": points}
                    frame_records.append({"timestamp_sec": round(timestamp_sec, 2), "angles": angles})

                frame_idx += 1
    finally:
        cap.release()

    duration_sec = round(total_frames / native_fps, 2) if total_frames > 0 else round(frame_idx / native_fps, 2)
    video_meta = {
        "engine": "mediapipe_pose_2d",
        "last_sample_sec": round((sampled_frames - 1) * frame_step / native_fps, 2) if sampled_frames else None,
        "sample_limit_reached": sampled_frames >= max_frames and frame_idx < total_frames,
        "duration_sec": duration_sec,
        "fps": round(native_fps, 2),
        "width": width,
        "height": height,
        "sampled_frames": sampled_frames,
        "detected_frames": detected_frames,
    }
    quality = assess_video_quality(sampled_frames, detected_frames, upper_visible_frames, lower_visible_frames)
    if quality["person_detected"]:
        quality["paired_angle_gaps"] = paired_angle_gaps(frame_records)
    joint_rom = summarize_joint_rom(frame_records)
    evaluation = evaluate_pose_from_metrics(
        joint_rom, quality, exercise_name=exercise_name, body_part=body_part
    )
    return {
        "preview": preview,
        "video_meta": video_meta,
        "quality": quality,
        "joint_rom": joint_rom,
        "evaluation": evaluation,
    }
