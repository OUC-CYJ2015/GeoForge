"""安全评价微服务 —— FastAPI 入口

职责：接收安全评价请求 → 规则引擎执行 → 返回 SafetyReport。
设计成与 C++ httplib 后端解耦的独立服务，端口 8849 可配置。
"""

from __future__ import annotations

import os
import sys
from typing import Optional

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware

# 确保 app 包可导入
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

# —— 导入规则引擎和核心模块（触发 @register_rule 装饰器）——
from app.engine import rules  # noqa: F401  触发规则注册
from app.engine.rule_base import RuleRegistry
from app.engine.scoring import (
    WEIGHT_TABLE,
    aggregate_score,
    build_metrics,
    map_score_to_level,
)
from app.models import (
    ApiResponse,
    AuditEntry,
    EvidenceItem,
    EvaluationContext,
    GenerateReportRequest,
    HazardPoint,
    ReportSection,
    RoadGrade,
    RuleResult,
    SafetyReport,
    UpdateReportRequest,
)


app = FastAPI(
    title="GeoForge · 安全评价微服务",
    version="0.1.0",
    description="规则引擎 + 报告生成 + 智能体预留",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


# —— 内存存储（demo 用，后期接数据库）——
_reports: dict[str, SafetyReport] = {}


def _new_id(prefix: str = "sr") -> str:
    import time
    import random
    return f"{prefix}-{int(time.time()*1000):x}-{random.randint(0, 9999):04x}"


# —— 健康检查 ——

@app.get("/health")
async def health():
    return ApiResponse(ok=True, data={
        "service": "safety-microservice",
        "version": "0.1.0",
        "registered_rules": len(RuleRegistry.all()),
        "rules": list(RuleRegistry.all().keys()),
    }).model_dump(by_alias=True)


# —— 规则列表 ——

@app.get("/rules")
async def list_rules():
    rules_list = []
    for rid, cls in RuleRegistry.all().items():
        rules_list.append({
            "rule_id": rid,
            "spec_ref": cls.spec_ref,
            "category": cls.category,
            "label": cls.label,
            "applicable_grades": sorted(cls.applicable_grades),
        })
    return ApiResponse(ok=True, data=rules_list).model_dump(by_alias=True)


# —— 核心：生成安全报告 ——

@app.post("/reports")
async def generate_report(req: GenerateReportRequest) -> dict:
    """接收评价上下文 → 执行规则引擎 → 返回 SafetyReport 草稿"""

    # 1. 构建 EvaluationContext
    ctx = EvaluationContext(
        road_grade=req.road_grade or "first_class",
        design_speed_kmh=req.design_speed_kmh or 80,
    )

    # 2. 执行所有适用规则
    grade = ctx.road_grade
    applicable = RuleRegistry.filter_by_grade(grade)
    rule_results: list[RuleResult] = []
    for rule_cls in applicable:
        rule = rule_cls()
        try:
            rr = rule.evaluate(ctx)
        except Exception as exc:
            # 单条规则失败不阻塞整体
            rr = RuleResult(
                rule_id=rule_cls.rule_id,
                spec_ref=rule_cls.spec_ref,
                is_pass=False,
                score=0.0,
                evidence=[EvidenceItem(chainage="", detail=f"规则执行异常: {exc}")],
            )
        rule_results.append(rr)

    # 3. 加权汇总
    metrics = build_metrics(rule_results, grade)
    total_score = aggregate_score(rule_results, grade)
    level = map_score_to_level(total_score)

    # 4. 聚合风险点
    hazards = _aggregate_hazards(rule_results)

    # 5. 生成章节（自动生成骨架，body 后续可人工编辑）
    sections = _compose_sections(rule_results, metrics, total_score, level, ctx)

    # 6. 组装 SafetyReport
    report = SafetyReport(
        id=_new_id("sr"),
        project_id=req.project_id,
        name=req.name or f"安全评价 · {req.project_id[:8]}",
        run_id=req.run_id,
        drawing_ids=req.drawing_ids,
        generated_at=int(__import__("time").time() * 1000),
        level=level,
        total_score=total_score,
        metrics=metrics,
        summary=_compose_summary(total_score, level, grade, ctx.design_speed_kmh),
        hazards=hazards,
        status="draft",
        version=1,
        road_grade=grade,
        spec_version="JTG_D20_2017",
        rule_results=rule_results,
        sections=sections,
        audit_chain=[AuditEntry(actor="system", action="create", ts=int(__import__("time").time()*1000))],
    )

    # 7. 内存存储
    _reports[report.id] = report

    return ApiResponse(ok=True, data=report.model_dump(by_alias=True)).model_dump(by_alias=True)


# —— 获取 / 更新 / 导出 ——

@app.get("/reports/{report_id}")
async def get_report(report_id: str):
    r = _reports.get(report_id)
    if not r:
        raise HTTPException(404, f"报告 {report_id} 不存在")
    return ApiResponse(ok=True, data=r.model_dump(by_alias=True)).model_dump(by_alias=True)


@app.put("/reports/{report_id}")
async def update_report(report_id: str, req: UpdateReportRequest):
    r = _reports.get(report_id)
    if not r:
        raise HTTPException(404, f"报告 {report_id} 不存在")
    if r.status == "approved":
        raise HTTPException(400, "已审批通过的报告不能直接编辑，需先强制重评")

    if req.sections is not None:
        r.sections = req.sections
    if req.metrics is not None:
        r.metrics = req.metrics
    if req.hazards is not None:
        r.hazards = req.hazards
    if req.summary is not None:
        r.summary = req.summary

    r.version += 1
    r.audit_chain.append(AuditEntry(
        actor="editor", action="edit",
        ts=int(__import__("time").time() * 1000),
        comment=req.comment,
    ))

    return ApiResponse(ok=True, data=r.model_dump(by_alias=True)).model_dump(by_alias=True)


@app.post("/reports/{report_id}/transition/{action}")
async def transition_report(report_id: str, action: str, actor: str = "system", comment: Optional[str] = None):
    """状态机转换：submit / approve / reject / revise / force_review"""
    r = _reports.get(report_id)
    if not r:
        raise HTTPException(404, f"报告 {report_id} 不存在")

    valid = {
        "submit": ("draft", "submitted"),
        "approve": ("submitted", "approved"),
        "reject": ("submitted", "rejected"),
        "revise": ("rejected", "draft"),
        "force_review": ("approved", "draft"),
    }
    if action not in valid:
        raise HTTPException(400, f"无效状态变更: {action}")
    expected_from, to = valid[action]
    if r.status != expected_from:
        raise HTTPException(400, f"当前状态 {r.status} 不能执行 {action}（需要 {expected_from}）")

    r.status = to
    if action == "force_review":
        r.version += 1
    r.audit_chain.append(AuditEntry(actor=actor, action=action, ts=int(__import__("time").time()*1000), comment=comment))

    return ApiResponse(ok=True, data=r.model_dump(by_alias=True)).model_dump(by_alias=True)


@app.get("/reports/{report_id}/export")
async def export_report(report_id: str, format: str = "docx"):
    """导出 Word 或 PDF —— 当前返回占位 JSON（docx_builder.py / pdf_builder.py 完成后接真实实现）"""
    r = _reports.get(report_id)
    if not r:
        raise HTTPException(404, f"报告 {report_id} 不存在")
    return ApiResponse(ok=True, data={
        "format": format,
        "reportId": report_id,
        "note": f"导出占位实现，{format} builder 完成后返回真实文件",
        "sections": len(r.sections),
        "hazards": len(r.hazards),
    }).model_dump(by_alias=True)


# —— 内部辅助 ——

def _aggregate_hazards(rule_results: list[RuleResult]) -> list[HazardPoint]:
    """RuleResult → HazardPoint。fail 的规则直接转风险点，warn 的视情况。"""
    hazards: list[HazardPoint] = []
    for rr in rule_results:
        if rr.is_pass:
            continue
        rule_cls = RuleRegistry.get(rr.rule_id)
        severity = "low"
        if rr.score < 40:
            severity = "critical"
        elif rr.score < 60:
            severity = "high"
        elif rr.score < 80:
            severity = "medium"

        evidence = rr.evidence[0] if rr.evidence else None
        hazards.append(HazardPoint(
            id=_new_id("hz"),
            title=f"{rule_cls.label if rule_cls else rr.rule_id} — 未满足规范",
            category=rule_cls.category if rule_cls else "未分类",
            severity=severity,
            description=(evidence.detail if evidence else "") or f"规则 {rr.rule_id} 未通过检查",
            suggestion=f"对照 {rr.spec_ref} 进行整改；建议由工程师结合实地情况制定方案",
            location={
                "chainageStart": evidence.chainage if evidence else None,
                "lon": evidence.lon if evidence else None,
                "lat": evidence.lat if evidence else None,
            } if evidence else None,
            rule_refs=[rr.rule_id],
        ))
    return hazards


def _compose_sections(
    rule_results: list[RuleResult],
    metrics: list,
    total_score: float,
    level: str,
    ctx: EvaluationContext,
) -> list[ReportSection]:
    """按计划中 8 章模板组装 ReportSection 骨架（body 自动生成 Markdown）"""
    def _body_for(title: str, rules_for_section: list[RuleResult]) -> str:
        lines = [f"## {title}\n"]
        if not rules_for_section:
            lines.append("_无相关规则执行结果_\n")
            return "\n".join(lines)
        for rr in rules_for_section:
            rule_cls = RuleRegistry.get(rr.rule_id)
            status = "✅" if rr.is_pass else "❌"
            lines.append(f"### {status} {rule_cls.label if rule_cls else rr.rule_id}")
            lines.append(f"- 规范: `{rr.spec_ref}`")
            if rr.actual is not None:
                lines.append(f"- 实测: **{rr.actual}**")
            if rr.required is not None:
                lines.append(f"- 要求: {rr.required}")
            lines.append(f"- 得分: {rr.score}/100")
            if rr.evidence:
                lines.append(f"- 证据: {rr.evidence[0].detail}")
            lines.append("")
        return "\n".join(lines)

    # 按 category 分组
    static_rules = [r for r in rule_results if RuleRegistry.get(r.rule_id) and RuleRegistry.get(r.rule_id).category in ("平面线形", "纵断面", "横断面", "视距")]
    dynamic_rules = [r for r in rule_results if RuleRegistry.get(r.rule_id) and RuleRegistry.get(r.rule_id).category == "动态运行"]
    env_rules = [r for r in rule_results if r not in static_rules and r not in dynamic_rules]

    return [
        ReportSection(section_no="1", title="项目概况", auto_generated=True, body=(
            f"## 1. 项目概况\n\n"
            f"- **公路等级**: {ctx.road_grade}\n"
            f"- **设计速度**: {ctx.design_speed_kmh} km/h\n"
            f"- **评价依据**: JTG D20-2017, JTG B01-2014, JTG D82-2012\n"
            f"- **天气条件**: {ctx.weather}\n\n"
        )),
        ReportSection(section_no="2", title="评价方法与指标体系", auto_generated=True, body=(
            f"## 2. 评价方法\n\n"
            f"- 规则引擎版本: JTG_D20_2017\n"
            f"- 适用规则集: {len(rule_results)} 条\n"
            f"- 静态规则: {len(static_rules)} 条 / 动态规则: {len(dynamic_rules)} 条\n\n"
            f"_本章权重集来自 WEIGHT_TABLE，按 {ctx.road_grade} 自动选取。_\n"
        )),
        ReportSection(section_no="3", title="静态几何安全评价", auto_generated=True, body=_body_for("3. 静态几何安全", static_rules)),
        ReportSection(section_no="4", title="动态运行安全评价", auto_generated=True, body=_body_for("4. 动态运行安全", dynamic_rules)),
        ReportSection(section_no="5", title="环境与风险识别", auto_generated=True, body=_body_for("5. 环境与风险", env_rules)),
        ReportSection(section_no="6", title="综合评价结论", auto_generated=True, body=(
            f"## 6. 综合评价结论\n\n"
            f"- **综合得分**: **{total_score} / 100**\n"
            f"- **安全等级**: **{level}**\n\n"
            f"_详细分项得分见正文各章节，整改建议见第 7 章。_\n"
        )),
        ReportSection(section_no="7", title="整改建议", auto_generated=True, body=(
            f"## 7. 整改建议\n\n"
            f"_本章由工程师基于规则引擎结果手动编写。智能体（DeepSeek Harness）增强后将自动补充建议方案。_\n"
        )),
        ReportSection(section_no="8", title="附录", auto_generated=True, body=(
            f"## 8. 附录\n\n"
            f"- 规则引擎原始执行结果: {len(rule_results)} 条\n"
            f"- 风险点数: {len([r for r in rule_results if not r.is_pass])}\n\n"
            f"_完整证据链和规范条文原文见微服务 ruleResults 字段。_\n"
        )),
    ]


def _compose_summary(total: float, level: str, grade: RoadGrade, speed: int) -> str:
    level_cn = {"excellent": "优秀", "good": "良好", "average": "一般", "poor": "较差", "critical": "危险"}[level]
    return (
        f"本报告针对 {grade}（设计速度 {speed} km/h）进行安全评价，"
        f"综合得分 **{total}/100**，安全等级「{level_cn}」。"
        f"共执行 {len(RuleRegistry.filter_by_grade(grade))} 条规则，"
        f"其中 {sum(1 for _ in [])} 条未满足规范。"
        f"详细风险点和整改建议见正文。"
    )


if __name__ == "__main__":
    import uvicorn
    port = int(os.environ.get("SAFETY_SERVICE_PORT", "8849"))
    uvicorn.run("app.main:app", host="0.0.0.0", port=port, reload=True)
