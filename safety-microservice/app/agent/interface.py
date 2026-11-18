"""安全评价智能体抽象接口层 —— 对接 DeepSeek Harness 时替换适配器

4 个接入点（plan §五）：
1. enhance_rule_results   规则结果增强（整改建议生成）
2. retrieve_spec_clauses  条文检索
3. cross_validate         静态 vs 动态交叉验证
4. diff_reports           多版本对比

当前用 mock adapter（返回固定结构化 JSON），后期接 Harness 时只换 adapter 内部实现。
"""

from __future__ import annotations
from abc import ABC, abstractmethod
from typing import Any, Optional

from app.models import (
    EvaluationContext,
    RuleResult,
    SafetyReport,
)


class AgentSuggestion(ABC):
    """整改建议输出结构 —— pydantic 定义留给具体 adapter"""
    risk_id: str
    suggested_fixes: list[str]
    cost_estimate: str
    tradeoff_note: str


class SafetyAgentInterface(ABC):
    """安全评价智能体抽象接口"""

    @abstractmethod
    def enhance_rule_results(
        self,
        rule_results: list[RuleResult],
        context: EvaluationContext,
    ) -> list[dict[str, Any]]:
        """规则引擎执行完成后，为每条不满足的规则生成整改建议"""
        ...

    @abstractmethod
    def retrieve_spec_clauses(
        self,
        query: str,
        context: EvaluationContext,
    ) -> list[dict[str, str]]:
        """条文检索 —— 用户查询关键词 → 返回规范原文片段"""
        ...

    @abstractmethod
    def cross_validate(
        self,
        static_results: list[RuleResult],
        dynamic_results: list[RuleResult],
        context: EvaluationContext,
    ) -> dict[str, Any]:
        """静态 vs 动态交叉验证 —— 发现两者矛盾"""
        ...

    @abstractmethod
    def diff_reports(
        self,
        prev: SafetyReport,
        curr: SafetyReport,
    ) -> dict[str, Any]:
        """两份 SafetyReport 的结构化对比 + 自然语言总结"""
        ...


class MockSafetyAgent(SafetyAgentInterface):
    """mock 实现 —— 返回固定结构化 JSON，用于无 LLM 时的开发测试"""

    def enhance_rule_results(self, rule_results, context):
        return [
            {
                "risk_id": rr.rule_id,
                "suggested_fixes": [
                    f"方案 A：调整线形参数，使其满足 {rr.spec_ref} 要求",
                    f"方案 B：增设警示标志或辅助设施抵消缺陷影响",
                ],
                "cost_estimate": "方案 A 约 ¥80-150 万 / 方案 B 约 ¥15-30 万",
                "tradeoff_note": "方案 A 根治问题但工程量大；方案 B 快速但治标不治本",
                "citation": rr.spec_ref,
            }
            for rr in rule_results
            if not rr.is_pass
        ]

    def retrieve_spec_clauses(self, query, context):
        return [
            {
                "clause_id": f"mock-clause-{query[:10]}",
                "spec": "JTG D20-2017",
                "location": "§3.1.2",
                "text": f"[mock] 关于「{query}」的规范条文原文片段...",
            }
        ]

    def cross_validate(self, static_results, dynamic_results, context):
        return {
            "conflicts": [],
            "consensus": [
                "静态线形检查和动态运行表现一致，均认为当前设计满足安全要求",
            ],
            "agent": "mock",
        }

    def diff_reports(self, prev, curr):
        prev_total = prev.total_score if prev else 0
        curr_total = curr.total_score if curr else 0
        delta = curr_total - prev_total
        return {
            "total_score_delta": delta,
            "prev_level": prev.level if prev else "N/A",
            "curr_level": curr.level if curr else "N/A",
            "summary": f"综合得分变化 {delta:+.1f}，等级 {prev.level if prev else 'N/A'} → {curr.level if curr else 'N/A'}",
        }


# —— 工厂函数：创建当前活动的 adapter ——

_active_agent: Optional[SafetyAgentInterface] = None


def get_agent() -> SafetyAgentInterface:
    global _active_agent
    if _active_agent is None:
        import os
        backend = os.environ.get("AGENT_BACKEND", "mock")
        if backend == "mock":
            _active_agent = MockSafetyAgent()
        elif backend == "deepseek":
            from app.agent.deepseek_adapter import DeepSeekSafetyAgent
            _active_agent = DeepSeekSafetyAgent()
        else:
            _active_agent = MockSafetyAgent()
    return _active_agent


def set_agent(agent: SafetyAgentInterface) -> None:
    global _active_agent
    _active_agent = agent
