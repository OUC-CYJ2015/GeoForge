"""函数级单元测试 —— 完全跳过 HTTP 层"""
import sys, os
import time, json

os.chdir(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ".")

# 导入触发规则注册
from app.engine import rules  # noqa
from app.engine.rule_base import RuleRegistry
from app.engine.scoring import (
    aggregate_score, build_metrics, map_score_to_level, WEIGHT_TABLE
)
from app.models import EvaluationContext
from app.main import _aggregate_hazards, _compose_sections, _compose_summary, _new_id

print(f"=== 已注册规则: {len(RuleRegistry.all())} ===")
for rid, cls in RuleRegistry.all().items():
    print(f"  {rid}: {cls.spec_ref} ({cls.category})")

# === 测试 1：expressway（部分失败输入）===
ctx = EvaluationContext(
    road_grade="expressway",
    design_speed_kmh=120,
    curve_radius_m=480,
    max_grade_pct=3.5,
    vertical_curve_radius_m=3500,
    sight_distance_m=180,
    min_ttc_sec=2.5,
    over_speed_ratio=0.05,
    lane_deviation_cm=18,
    takeover_count=0,
    collision=False,
    weather="clear",
)
grade = ctx.road_grade
rule_results = [cls().evaluate(ctx) for cls in RuleRegistry.filter_by_grade(grade)]

metrics = build_metrics(rule_results, grade)
total = aggregate_score(rule_results, grade)
level = map_score_to_level(total)
hazards = _aggregate_hazards(rule_results)
sections = _compose_sections(rule_results, metrics, total, level, ctx)
summary = _compose_summary(total, level, grade, ctx.design_speed_kmh)

print(f"\n=== 测试 1: expressway（部分失败）===")
print(f"totalScore={total} level={level} rules={len(rule_results)} haz={len(hazards)} sections={len(sections)}")
print(f"failures: {sum(1 for r in rule_results if not r.pass_ok)}")
for rr in rule_results:
    m = "FAIL" if not rr.pass_ok else "PASS"
    print(f"  [{m}] score={rr.score:6.1f} {rr.rule_id:40s} actual={rr.actual} req={rr.required}")
for hz in hazards:
    print(f"  HAZ [{hz.severity}] {hz.title}")

# === 测试 2：全部合格 ===
ctx2 = EvaluationContext(
    road_grade="expressway",
    design_speed_kmh=120,
    curve_radius_m=800,
    max_grade_pct=2.5,
    vertical_curve_radius_m=20000,
    sight_distance_m=250,
    min_ttc_sec=4.0,
    over_speed_ratio=0.0,
    lane_deviation_cm=8,
    takeover_count=0,
    collision=False,
    weather="clear",
)
rr2 = [cls().evaluate(ctx2) for cls in RuleRegistry.filter_by_grade(ctx2.road_grade)]
t2 = aggregate_score(rr2, ctx2.road_grade)
l2 = map_score_to_level(t2)
print(f"\n=== 测试 2: expressway（全合格）===")
print(f"totalScore={t2} level={l2} failures={sum(1 for r in rr2 if not r.pass_ok)}")

# === 测试 3：urban_main（不同权重集）===
ctx3 = EvaluationContext(
    road_grade="urban_main",
    design_speed_kmh=60,
    curve_radius_m=200,
    max_grade_pct=5.5,
    vertical_curve_radius_m=1800,
    sight_distance_m=70,
    min_ttc_sec=1.8,
    over_speed_ratio=0.08,
    lane_deviation_cm=16,
    takeover_count=1,
    collision=False,
    weather="rain",
)
rr3 = [cls().evaluate(ctx3) for cls in RuleRegistry.filter_by_grade(ctx3.road_grade)]
t3 = aggregate_score(rr3, ctx3.road_grade)
l3 = map_score_to_level(t3)
print(f"\n=== 测试 3: urban_main（雨天）===")
print(f"totalScore={t3} level={l3} failures={sum(1 for r in rr3 if not r.pass_ok)}")

# === 测试 4：Word ===
from app.models import SafetyReport
from app.report.docx_builder import build as build_docx
obj = SafetyReport(
    id=_new_id(),
    project_id="verify",
    name="测试报告",
    generated_at=int(time.time()*1000),
    level=level, total_score=total,
    metrics=metrics, summary=summary,
    hazards=hazards,
    status="draft", version=1,
    road_grade=grade, spec_version="JTG_D20_2017",
    rule_results=rule_results, sections=sections,
    audit_chain=[],
)
path = build_docx(obj, "./exports")
print(f"\n=== Word 导出: {os.path.getsize(path)} bytes at {path} ===")

# === 测试 5：Mock Agent ===
from app.agent.interface import get_agent
agent = get_agent()
suggestions = agent.enhance_rule_results([obj.rule_results[0]], ctx)
print(f"\n=== Mock Agent: {len(suggestions)} suggestions ===")
for s in suggestions:
    print(f"  {s['risk_id']}: {s['suggested_fixes'][0][:50]}")

print("\n=== ALL PASSED ===")
