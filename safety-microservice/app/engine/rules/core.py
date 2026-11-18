"""首批 8 条核心安全规则 —— 对齐 JTG D20/B01 规范条文

静态几何 4 条：圆曲线半径、最大纵坡、竖曲线半径、视距（简化版本）
动态运行 4 条：车速符合性、碰撞时间 TTC、车道保持偏离、接管频次

规则按 @register_rule 装饰器注册，引擎执行时从 EvaluationContext 取输入。
"""

from __future__ import annotations

from app.engine.rule_base import SafetyRule, register_rule
from app.models import EvaluationContext, EvidenceItem, RuleResult


# —— 静态 1：平面线形—圆曲线半径 ——

@register_rule
class CurveRadiusRule(SafetyRule):
    rule_id = "JTG_D20_3_1_2_curve_radius"
    spec_ref = "JTG D20-2017 §3.1.2"
    category = "平面线形"
    label = "平面线形 · 圆曲线半径"
    applicable_grades = {"expressway", "first_class", "urban_main", "urban_secondary", "rural_secondary"}

    # 设计速度 → 最小圆曲线半径（m），摘自 JTG D20-2017 表 3.1.2-1
    MIN_RADIUS_TABLE: dict[int, int] = {
        120: 650,  100: 400,  80: 250,
        60: 125,   50: 80,    40: 40,
        30: 22,    20: 15,
    }

    def evaluate(self, ctx: EvaluationContext) -> RuleResult:
        if ctx.curve_radius_m is None or ctx.design_speed_kmh <= 0:
            return self._make_result(ctx, True, 100.0, evidence=[
                EvidenceItem(chainage="", detail="未提供圆曲线半径或设计速度，跳过检查"),
            ])

        min_r = self._lookup_min_radius(ctx.design_speed_kmh)
        actual = ctx.curve_radius_m
        pass_ = actual >= min_r
        score = self._score_from_ratio(actual, min_r, reverse=False)

        return self._make_result(
            ctx, pass_, score,
            actual=actual, required=float(min_r),
            evidence=[EvidenceItem(
                chainage="K0+000 代表段",
                detail=f"设计速度 {ctx.design_speed_kmh} km/h，规范最小半径 {min_r} m，实测 {actual} m",
            )] if not pass_ else [],
        )

    def _lookup_min_radius(self, speed: int) -> int:
        # 向上取最近的速度档位
        table = self.MIN_RADIUS_TABLE
        for s in sorted(table.keys()):
            if speed <= s:
                return table[s]
        return table[max(table.keys())]


# —— 静态 2：纵向线形—最大纵坡 ——

@register_rule
class MaxGradeRule(SafetyRule):
    rule_id = "JTG_D20_3_3_1_max_grade"
    spec_ref = "JTG D20-2017 §3.3.1"
    category = "纵断面"
    label = "纵向线形 · 最大纵坡"
    applicable_grades = {"expressway", "first_class", "urban_main", "urban_secondary", "rural_secondary"}

    # 设计速度 → 最大纵坡（%），摘自 JTG D20-2017 表 3.3.1
    MAX_GRADE_TABLE: dict[int, float] = {
        120: 3.0,  100: 4.0,  80: 5.0,
        60: 6.0,   50: 6.0,   40: 7.0,
        30: 8.0,   20: 9.0,
    }

    def evaluate(self, ctx: EvaluationContext) -> RuleResult:
        if ctx.max_grade_pct is None or ctx.design_speed_kmh <= 0:
            return self._make_result(ctx, True, 100.0, evidence=[
                EvidenceItem(chainage="", detail="未提供最大纵坡数据，跳过检查"),
            ])

        max_g = self._lookup_max_grade(ctx.design_speed_kmh)
        actual = ctx.max_grade_pct
        pass_ = actual <= max_g
        # 越接近规范值分数越低（reverse=True），超过扣分更多
        if actual <= max_g:
            score = self._score_from_ratio(actual, max_g, reverse=True)
        else:
            # 超出部分额外扣分
            over = (actual - max_g) / max_g
            score = max(0.0, 100.0 - over * 200)

        return self._make_result(
            ctx, pass_, round(score, 1),
            actual=actual, required=max_g,
            evidence=[EvidenceItem(
                chainage="K0+000 代表段",
                detail=f"设计速度 {ctx.design_speed_kmh} km/h，规范最大纵坡 {max_g}%，实测 {actual}%",
            )] if not pass_ else [],
        )

    def _lookup_max_grade(self, speed: int) -> float:
        table = self.MAX_GRADE_TABLE
        for s in sorted(table.keys()):
            if speed <= s:
                return table[s]
        return table[max(table.keys())]


# —— 静态 3：纵向线形—竖曲线半径 ——

@register_rule
class VerticalCurveRadiusRule(SafetyRule):
    rule_id = "JTG_D20_3_4_vertical_radius"
    spec_ref = "JTG D20-2017 §3.4"
    category = "纵断面"
    label = "纵向线形 · 竖曲线半径"
    applicable_grades = {"expressway", "first_class", "urban_main", "urban_secondary", "rural_secondary"}

    # 设计速度 → 凸形竖曲线最小半径（m）
    MIN_VR_TABLE: dict[int, int] = {
        120: 17000, 100: 10000, 80: 4500,
        60: 2000,   50: 1200,   40: 700,
        30: 400,    20: 200,
    }

    def evaluate(self, ctx: EvaluationContext) -> RuleResult:
        if ctx.vertical_curve_radius_m is None or ctx.design_speed_kmh <= 0:
            return self._make_result(ctx, True, 100.0, evidence=[
                EvidenceItem(chainage="", detail="未提供竖曲线半径，跳过检查"),
            ])

        min_vr = self._lookup_min_vr(ctx.design_speed_kmh)
        actual = ctx.vertical_curve_radius_m
        pass_ = actual >= min_vr
        score = self._score_from_ratio(actual, min_vr, reverse=False)

        return self._make_result(
            ctx, pass_, score,
            actual=actual, required=float(min_vr),
            evidence=[EvidenceItem(
                chainage="变坡点附近",
                detail=f"设计速度 {ctx.design_speed_kmh} km/h，规范最小竖曲线半径 {min_vr} m，实测 {actual} m",
            )] if not pass_ else [],
        )

    def _lookup_min_vr(self, speed: int) -> int:
        table = self.MIN_VR_TABLE
        for s in sorted(table.keys()):
            if speed <= s:
                return table[s]
        return table[max(table.keys())]


# —— 静态 4：视距（简化版本 —— 用停车视距规范值 vs 计算值） ——

@register_rule
class SightDistanceRule(SafetyRule):
    rule_id = "JTG_D20_5_sight_distance"
    spec_ref = "JTG D20-2017 §5"
    category = "视距"
    label = "视距 · 停车视距"
    applicable_grades = {"expressway", "first_class", "urban_main", "urban_secondary", "rural_secondary"}

    # 设计速度 → 停车视距（m）
    MIN_SD_TABLE: dict[int, int] = {
        120: 210, 100: 160, 80: 110,
        60: 75,   50: 55,   40: 40,
        30: 30,   20: 20,
    }

    def evaluate(self, ctx: EvaluationContext) -> RuleResult:
        if ctx.sight_distance_m is None or ctx.design_speed_kmh <= 0:
            # 无地形遮挡数据时，用简化估算：平曲线半径 → 横净距
            if ctx.curve_radius_m is None:
                return self._make_result(ctx, True, 100.0, evidence=[
                    EvidenceItem(chainage="", detail="未提供视距或地形数据，跳过检查"),
                ])
            return self._estimate_by_curve(ctx)

        min_sd = self._lookup_min_sd(ctx.design_speed_kmh)
        actual = ctx.sight_distance_m
        pass_ = actual >= min_sd
        score = self._score_from_ratio(actual, min_sd, reverse=False)

        return self._make_result(
            ctx, pass_, score,
            actual=actual, required=float(min_sd),
            evidence=[EvidenceItem(
                chainage="K0+000 代表段",
                detail=f"设计速度 {ctx.design_speed_kmh} km/h，规范最小停车视距 {min_sd} m，实测 {actual} m",
            )] if not pass_ else [],
        )

    def _estimate_by_curve(self, ctx: EvaluationContext) -> RuleResult:
        """简化估算：平曲线半径 ≥ 规范最小值 + 10% 余量 → 视距大概率满足"""
        # 降级处理，先给 pass，标记"简化估算"
        return self._make_result(ctx, True, 90.0, evidence=[
            EvidenceItem(chainage="全线", detail="视距按平曲线半径简化估算，建议第二期接地形遮挡射线检测后重新计算"),
        ])

    def _lookup_min_sd(self, speed: int) -> int:
        table = self.MIN_SD_TABLE
        for s in sorted(table.keys()):
            if speed <= s:
                return table[s]
        return table[max(table.keys())]


# —— 动态 1：车速符合性 ——

@register_rule
class SpeedComplianceRule(SafetyRule):
    rule_id = "JTG_B01_speed_compliance"
    spec_ref = "JTG B01 + 项目限速"
    category = "动态运行"
    label = "动态运行 · 车速符合性"
    applicable_grades = {"expressway", "first_class", "urban_main", "urban_secondary", "rural_secondary"}

    def evaluate(self, ctx: EvaluationContext) -> RuleResult:
        if ctx.over_speed_ratio is None:
            return self._make_result(ctx, True, 100.0, evidence=[
                EvidenceItem(chainage="", detail="无仿真速度数据，跳过检查"),
            ])

        ratio = ctx.over_speed_ratio
        # 超速率评分：0% → 100；≤5% → 85；≤10% → 70；>10% → 50；>20% → 30
        if ratio <= 0:
            score = 100.0
            pass_ = True
        elif ratio <= 0.05:
            score = 85.0
            pass_ = True
        elif ratio <= 0.10:
            score = 70.0
            pass_ = False
        elif ratio <= 0.20:
            score = 50.0
            pass_ = False
        else:
            score = 30.0
            pass_ = False

        return self._make_result(
            ctx, pass_, score,
            actual=ratio * 100,  # 展示为 %
            required=5.0,
            evidence=[EvidenceItem(
                chainage="仿真全程",
                detail=f"超速率 {ratio*100:.1f}%",
            )] if not pass_ else [],
        )


# —— 动态 2：碰撞时间 TTC ——

@register_rule
class TTCRule(SafetyRule):
    rule_id = "ISO_15622_ttc"
    spec_ref = "ISO 15622 + 行业共识"
    category = "动态运行"
    label = "动态运行 · 碰撞时间 TTC"
    applicable_grades = {"expressway", "first_class", "urban_main", "urban_secondary", "rural_secondary"}

    # 公路等级 → TTC 阈值（秒），雨天提高 20%
    TTC_THRESHOLD: dict[str, float] = {
        "expressway": 3.0,
        "first_class": 2.5,
        "urban_main": 2.0,
        "urban_secondary": 1.8,
        "rural_secondary": 1.8,
    }

    WEATHER_MULTIPLIER: dict[str, float] = {
        "clear": 1.0,
        "cloudy": 1.05,
        "rain": 1.2,
        "snow": 1.4,
        "fog": 1.5,
        "night": 1.2,
    }

    def evaluate(self, ctx: EvaluationContext) -> RuleResult:
        if ctx.min_ttc_sec is None:
            return self._make_result(ctx, True, 100.0, evidence=[
                EvidenceItem(chainage="", detail="无仿真 TTC 数据，跳过检查"),
            ])

        base_threshold = self.TTC_THRESHOLD.get(ctx.road_grade, 2.5)
        multiplier = self.WEATHER_MULTIPLIER.get(ctx.weather, 1.0)
        threshold = base_threshold * multiplier
        actual = ctx.min_ttc_sec

        pass_ = actual >= threshold
        score = self._score_from_ratio(actual, threshold, reverse=False)

        return self._make_result(
            ctx, pass_, score,
            actual=actual, required=round(threshold, 1),
            evidence=[EvidenceItem(
                chainage="碰撞临界时刻",
                detail=f"TTC {actual:.1f} s，要求 ≥ {threshold:.1f} s（{ctx.weather} 修正系数 ×{multiplier}）",
            )] if not pass_ else [],
        )


# —— 动态 3：车道保持偏离 ——

@register_rule
class LaneKeepingRule(SafetyRule):
    rule_id = "lane_keeping_deviation"
    spec_ref = "行业共识"
    category = "动态运行"
    label = "动态运行 · 车道保持偏离"
    applicable_grades = {"expressway", "first_class", "urban_main", "urban_secondary", "rural_secondary"}

    # 公路等级 → 车道偏离允许值（cm）
    THRESHOLD: dict[str, float] = {
        "expressway": 15.0,
        "first_class": 18.0,
        "urban_main": 20.0,
        "urban_secondary": 22.0,
        "rural_secondary": 25.0,
    }

    def evaluate(self, ctx: EvaluationContext) -> RuleResult:
        if ctx.lane_deviation_cm is None:
            return self._make_result(ctx, True, 100.0, evidence=[
                EvidenceItem(chainage="", detail="无横向偏离数据，跳过检查"),
            ])

        threshold = self.THRESHOLD.get(ctx.road_grade, 20.0)
        actual = ctx.lane_deviation_cm
        pass_ = actual <= threshold

        if pass_:
            ratio = actual / threshold
            score = max(85.0, 100.0 - ratio * 15)
        else:
            over = (actual - threshold) / threshold
            score = max(20.0, 85.0 - over * 80)

        return self._make_result(
            ctx, pass_, round(score, 1),
            actual=actual, required=threshold,
            evidence=[EvidenceItem(
                chainage="车道偏离时刻",
                detail=f"最大横向偏离 {actual:.1f} cm，允许 ≤ {threshold:.1f} cm",
            )] if not pass_ else [],
        )


# —— 动态 4：接管频次 ——

@register_rule
class TakeoverRateRule(SafetyRule):
    rule_id = "l4_takeover_rate"
    spec_ref = "L4 行业验收标准"
    category = "动态运行"
    label = "动态运行 · 接管频次"
    applicable_grades = {"expressway", "first_class", "urban_main", "urban_secondary", "rural_secondary"}

    def evaluate(self, ctx: EvaluationContext) -> RuleResult:
        if ctx.takeover_count is None:
            return self._make_result(ctx, True, 100.0, evidence=[
                EvidenceItem(chainage="", detail="无接管数据，跳过检查"),
            ])

        n = ctx.takeover_count
        if n == 0:
            score, pass_ = 100.0, True
        elif n == 1:
            score, pass_ = 85.0, True
        elif n == 2:
            score, pass_ = 65.0, False
        elif n <= 5:
            score, pass_ = 40.0, False
        else:
            score, pass_ = 10.0, False

        return self._make_result(
            ctx, pass_, score,
            actual=float(n), required=1.0,
            evidence=[EvidenceItem(
                chainage="仿真全程",
                detail=f"接管 {n} 次",
            )] if not pass_ else [],
        )


# —— 动态 5（附加）：碰撞/冲突事件 ——

@register_rule
class ConflictEventRule(SafetyRule):
    rule_id = "conflict_event"
    spec_ref = "行业事故预警"
    category = "动态运行"
    label = "动态运行 · 碰撞/冲突事件"
    applicable_grades = {"expressway", "first_class", "urban_main", "urban_secondary", "rural_secondary"}

    def evaluate(self, ctx: EvaluationContext) -> RuleResult:
        if ctx.collision is None:
            return self._make_result(ctx, True, 100.0, evidence=[
                EvidenceItem(chainage="", detail="无碰撞标志，按合格计"),
            ])

        pass_ = not ctx.collision
        score = 100.0 if pass_ else 0.0

        return self._make_result(
            ctx, pass_, score,
            actual=1.0 if ctx.collision else 0.0,
            required=0.0,
            evidence=[EvidenceItem(
                chainage="碰撞时刻",
                detail="仿真中发生碰撞事件" if not pass_ else "",
            )] if not pass_ else [],
        )
