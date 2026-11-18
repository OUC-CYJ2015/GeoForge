"""DeepSeek 智能体适配器 —— 为后期 Harness 接入预留

当前：最简 HTTP 直连 DeepSeek API（/v1/chat/completions）
后期：替换为 Harness SDK 调用，agent 内部实现变动，接口签名不变

配置：
  DEEPSEEK_API_KEY     必填
  DEEPSEEK_BASE_URL    默认 https://api.deepseek.com
  DEEPSEEK_MODEL       默认 deepseek-chat
  AGENT_BACKEND        设为 "deepseek" 启用
"""

from __future__ import annotations
import os
import json
import httpx
from app.agent.interface import SafetyAgentInterface
from app.models import EvaluationContext, RuleResult, SafetyReport


class DeepSeekSafetyAgent(SafetyAgentInterface):
    def __init__(self):
        self.api_key = os.environ.get("DEEPSEEK_API_KEY", "")
        self.base_url = os.environ.get("DEEPSEEK_BASE_URL", "https://api.deepseek.com")
        self.model = os.environ.get("DEEPSEEK_MODEL", "deepseek-chat")

    def _call(self, system: str, user: str, schema_hint: str = "") -> str:
        if not self.api_key:
            return ""
        prompt = f"{user}\n\n{schema_hint}" if schema_hint else user
        try:
            with httpx.Client(timeout=30) as client:
                resp = client.post(
                    f"{self.base_url}/v1/chat/completions",
                    headers={"Authorization": f"Bearer {self.api_key}", "Content-Type": "application/json"},
                    json={
                        "model": self.model,
                        "messages": [
                            {"role": "system", "content": system},
                            {"role": "user", "content": prompt},
                        ],
                        "temperature": 0.3,
                    },
                )
                if resp.status_code == 200:
                    return resp.json()["choices"][0]["message"]["content"]
        except Exception:
            return ""
        return ""

    def enhance_rule_results(self, rule_results, context):
        failed = [r for r in rule_results if not r.is_pass]
        if not failed:
            return []
        system = "你是道路工程安全专家。以 JSON 数组输出整改建议。"
        user = json.dumps([
            {"rule_id": r.rule_id, "spec_ref": r.spec_ref, "score": r.score,
             "actual": r.actual, "required": r.required}
            for r in failed
        ], ensure_ascii=False, indent=2)
        hint = "每条建议包含 suggested_fixes（至少2个方案）、cost_estimate、tradeoff_note、citation"
        text = self._call(system, user, hint)
        if not text:
            return []
        try:
            return json.loads(text)
        except Exception:
            return []

    def retrieve_spec_clauses(self, query, context):
        system = "你是规范条文库。返回 JSON 数组，每项含 spec/location/text。"
        text = self._call(system, query)
        if not text:
            return []
        try:
            return json.loads(text)
        except Exception:
            return []

    def cross_validate(self, static_results, dynamic_results, context):
        system = "你是道路安全分析师。检查静态几何评价与动态运行评价的矛盾。"
        user = f"静态 pass={sum(1 for r in static_results if r.is_pass)}/{len(static_results)}\n动态 pass={sum(1 for r in dynamic_results if r.is_pass)}/{len(dynamic_results)}"
        text = self._call(system, user)
        return {"raw": text, "conflicts": [], "consensus": []}

    def diff_reports(self, prev, curr):
        delta = (curr.total_score if curr else 0) - (prev.total_score if prev else 0)
        return {
            "total_score_delta": delta,
            "prev_level": prev.level if prev else "N/A",
            "curr_level": curr.level if curr else "N/A",
            "summary": "（AI 增强可在此处接入 Harness 多 Agent 编排）",
        }
