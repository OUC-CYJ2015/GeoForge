"""规则引擎抽象基类 + 注册机制

每条安全评价规则继承 SafetyRule，实现 evaluate() 方法。
规则按 rule_id 注册到 RuleRegistry，引擎执行时按上下文选择并调用。
"""

from __future__ import annotations
from abc import ABC, abstractmethod
from typing import Callable, ClassVar

from app.models import EvaluationContext, RoadGrade, RuleResult, EvidenceItem


class SafetyRule(ABC):
    """单条安全规范比对规则的抽象基类"""

    rule_id: ClassVar[str] = ""          # e.g. "JTG_D20_3_1_2_curve_radius"
    spec_ref: ClassVar[str] = ""         # e.g. "JTG D20-2017 §3.1.2"
    category: ClassVar[str] = ""          # 平面线形 / 纵断面 / 横断面 / 视距 / 交叉口 / 动态运行 / 环境
    label: ClassVar[str] = ""             # 中文标签，报告用
    applicable_grades: ClassVar[set[RoadGrade]] = {"expressway", "first_class", "urban_main", "urban_secondary", "rural_secondary"}

    # 权重按公路等级给默认值（子类可覆盖）
    default_weight: ClassVar[dict[RoadGrade, float]] = {
        "expressway": 0.10,
        "first_class": 0.08,
        "urban_main": 0.08,
        "urban_secondary": 0.06,
        "rural_secondary": 0.06,
    }

    @classmethod
    def weight_for(cls, grade: RoadGrade) -> float:
        return cls.default_weight.get(grade, 0.08)

    @abstractmethod
    def evaluate(self, ctx: EvaluationContext) -> RuleResult:
        """执行规则检查，返回单条 RuleResult。

        ctx 中可能有 None 字段（对应图纸/仿真数据缺失），规则需要自行
        判断可用输入，数据不足时返回 score=100 且 pass_=True（"数据不足无法判定，记为合格"）
        或 pass_=False 并在 evidence 中说明。
        """
        ...

    # —— 方便子类的辅助方法 ——

    def _score_from_ratio(self, actual: float, required: float, reverse: bool = False) -> float:
        """比率评分：actual/required → 0-100。

        reverse=False（默认）：actual 越接近或超过 required 分数越高（适用于半径、宽度等"越大越好"）
        reverse=True：actual 越接近或低于 required 分数越高（适用于纵坡、超速率等"越小越好"）
        """
        if required <= 0:
            return 100.0
        ratio = actual / required
        if reverse:
            ratio = min(ratio, 1.0)
            score = max(0.0, 100.0 * (1.0 - ratio))
        else:
            ratio = max(0.0, min(ratio, 1.2))  # 截断到 1.2，超过 120% 都算满分
            score = 100.0 if ratio >= 1.0 else 100.0 * ratio
        return round(score, 1)

    def _make_result(
        self,
        ctx: EvaluationContext,
        is_pass: bool,
        score: float,
        actual: float | None = None,
        required: float | None = None,
        evidence: list[EvidenceItem] | None = None,
    ) -> RuleResult:
        return RuleResult(
            rule_id=self.rule_id,
            spec_ref=self.spec_ref,
            is_pass=is_pass,
            actual=actual,
            required=required,
            score=score,
            evidence=evidence or [],
        )


class RuleRegistry:
    """规则注册表 —— 装饰器注册 + 按 road_grade 筛选"""

    _registry: dict[str, type[SafetyRule]] = {}

    @classmethod
    def register(cls, rule_cls: type[SafetyRule]) -> type[SafetyRule]:
        rid = rule_cls.rule_id
        if not rid:
            raise ValueError(f"{rule_cls.__name__} 未定义 rule_id")
        if rid in cls._registry:
            raise ValueError(f"规则 {rid} 已注册")
        cls._registry[rid] = rule_cls
        return rule_cls

    @classmethod
    def get(cls, rule_id: str) -> type[SafetyRule] | None:
        return cls._registry.get(rule_id)

    @classmethod
    def all(cls) -> dict[str, type[SafetyRule]]:
        return dict(cls._registry)

    @classmethod
    def filter_by_grade(cls, grade: RoadGrade) -> list[type[SafetyRule]]:
        return [r for r in cls._registry.values() if grade in r.applicable_grades]


def register_rule(cls: type[SafetyRule]) -> type[SafetyRule]:
    """装饰器：@register_rule class MyRule(SafetyRule): ..."""
    return RuleRegistry.register(cls)
