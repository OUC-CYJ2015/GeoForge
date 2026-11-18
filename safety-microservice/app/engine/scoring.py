"""权重自适应 + 等级映射

将 RuleResult 列表 → 按 RoadGrade 权重加权 → 分项指标分 → 总分 → 五档等级。
"""

from __future__ import annotations

from app.engine.rule_base import RuleRegistry, SafetyRule
from app.models import (
    EvaluationContext,
    RoadGrade,
    RuleResult,
    SafetyLevel,
    SafetyMetricScore,
)


# 每个 RoadGrade → 权重集的完整定义（计划中 "评价指标体系" 章节对齐）
WEIGHT_TABLE: dict[RoadGrade, dict[str, float]] = {
    "expressway": {
        "JTG_D20_3_1_2_curve_radius": 0.12,
        "JTG_D20_3_2_bspline": 0.08,
        "JTG_D20_3_3_1_max_grade": 0.10,
        "JTG_D20_3_4_vertical_radius": 0.08,
        "JTG_D20_4_0_superelevation": 0.06,
        "JTG_D20_5_sight_distance": 0.12,
        "JTG_B01_speed_compliance": 0.14,
        "ISO_15622_ttc": 0.16,
        "lane_keeping_deviation": 0.10,
        "JTG_D20_6_accel_comfort": 0.08,
        "l4_takeover_rate": 0.14,
        "conflict_event": 0.10,
        "JTG_D82_5_pavement_friction": 0.06,
        "JTG_D82_6_nighting_illum": 0.04,
        "special_segment_recognition": 0.06,
        "intersection_channelization": 0.04,
    },
    "first_class": {
        "JTG_D20_3_1_2_curve_radius": 0.11,
        "JTG_D20_3_2_bspline": 0.07,
        "JTG_D20_3_3_1_max_grade": 0.10,
        "JTG_D20_3_4_vertical_radius": 0.07,
        "JTG_D20_4_0_superelevation": 0.05,
        "JTG_D20_5_sight_distance": 0.11,
        "JTG_B01_speed_compliance": 0.12,
        "ISO_15622_ttc": 0.14,
        "lane_keeping_deviation": 0.10,
        "JTG_D20_6_accel_comfort": 0.08,
        "l4_takeover_rate": 0.14,
        "conflict_event": 0.10,
        "JTG_D82_5_pavement_friction": 0.06,
        "JTG_D82_6_nighting_illum": 0.04,
        "special_segment_recognition": 0.06,
        "intersection_channelization": 0.05,
    },
    "urban_main": {
        "JTG_D20_3_1_2_curve_radius": 0.10,
        "JTG_D20_3_2_bspline": 0.07,
        "JTG_D20_3_3_1_max_grade": 0.12,
        "JTG_D20_3_4_vertical_radius": 0.07,
        "JTG_D20_4_0_superelevation": 0.05,
        "JTG_D20_5_sight_distance": 0.10,
        "JTG_B01_speed_compliance": 0.10,
        "ISO_15622_ttc": 0.12,
        "lane_keeping_deviation": 0.10,
        "JTG_D20_6_accel_comfort": 0.08,
        "l4_takeover_rate": 0.14,
        "conflict_event": 0.10,
        "JTG_D82_5_pavement_friction": 0.06,
        "JTG_D82_6_nighting_illum": 0.05,
        "special_segment_recognition": 0.06,
        "intersection_channelization": 0.05,
    },
    "urban_secondary": {
        "JTG_D20_3_1_2_curve_radius": 0.08,
        "JTG_D20_3_2_bspline": 0.06,
        "JTG_D20_3_3_1_max_grade": 0.10,
        "JTG_D20_3_4_vertical_radius": 0.06,
        "JTG_D20_4_0_superelevation": 0.04,
        "JTG_D20_5_sight_distance": 0.10,
        "JTG_B01_speed_compliance": 0.08,
        "ISO_15622_ttc": 0.10,
        "lane_keeping_deviation": 0.10,
        "JTG_D20_6_accel_comfort": 0.08,
        "l4_takeover_rate": 0.14,
        "conflict_event": 0.10,
        "JTG_D82_5_pavement_friction": 0.06,
        "JTG_D82_6_nighting_illum": 0.06,
        "special_segment_recognition": 0.06,
        "intersection_channelization": 0.07,
    },
    "rural_secondary": {
        "JTG_D20_3_1_2_curve_radius": 0.08,
        "JTG_D20_3_2_bspline": 0.06,
        "JTG_D20_3_3_1_max_grade": 0.12,
        "JTG_D20_3_4_vertical_radius": 0.06,
        "JTG_D20_4_0_superelevation": 0.04,
        "JTG_D20_5_sight_distance": 0.10,
        "JTG_B01_speed_compliance": 0.08,
        "ISO_15622_ttc": 0.10,
        "lane_keeping_deviation": 0.08,
        "JTG_D20_6_accel_comfort": 0.08,
        "l4_takeover_rate": 0.12,
        "conflict_event": 0.10,
        "JTG_D82_5_pavement_friction": 0.06,
        "JTG_D82_6_nighting_illum": 0.06,
        "special_segment_recognition": 0.06,
        "intersection_channelization": 0.07,
    },
}


def map_score_to_level(total: float) -> SafetyLevel:
    """总分 → 五档等级（与前端 SafetyLevel 对齐）"""
    if total >= 90:
        return "excellent"
    if total >= 78:
        return "good"
    if total >= 62:
        return "average"
    if total >= 45:
        return "poor"
    return "critical"


def build_metrics(rule_results: list[RuleResult], grade: RoadGrade) -> list[SafetyMetricScore]:
    """RuleResult 列表 → 前端展示用的分项指标分数。

    每条 RuleResult 本身就是一个分项指标，权重从 WEIGHT_TABLE 取（fallback 到规则自身默认权重）。
    """
    weight_map = WEIGHT_TABLE.get(grade, WEIGHT_TABLE["first_class"])
    metrics: list[SafetyMetricScore] = []
    for rr in rule_results:
        rule_cls = RuleRegistry.get(rr.rule_id)
        label = rule_cls.label if rule_cls else rr.rule_id
        category = rule_cls.category if rule_cls else ""
        weight = weight_map.get(rr.rule_id, rule_cls.weight_for(grade) if rule_cls else 0.05)
        note = ""
        if not rr.is_pass:
            if rr.actual is not None and rr.required is not None:
                note = f"{rr.actual:.1f} vs 规范 {rr.required:.1f}"
            else:
                note = "未满足规范要求"
        elif rr.score < 85:
            note = "临界，建议关注"
        metrics.append(SafetyMetricScore(
            key=rr.rule_id,
            label=label,
            score=rr.score,
            weight=round(weight, 2),
            note=note,
        ))
    return metrics


def aggregate_score(rule_results: list[RuleResult], grade: RoadGrade) -> float:
    """按权重表加权求总分。权重未覆盖的 rule 取 0.05。"""
    weight_map = WEIGHT_TABLE.get(grade, WEIGHT_TABLE["first_class"])
    total_weight = 0.0
    weighted_sum = 0.0
    for rr in rule_results:
        rule_cls = RuleRegistry.get(rr.rule_id)
        w = weight_map.get(rr.rule_id, rule_cls.weight_for(grade) if rule_cls else 0.05)
        weighted_sum += rr.score * w
        total_weight += w
    if total_weight <= 0:
        return 0.0
    return round(weighted_sum / total_weight, 1)
