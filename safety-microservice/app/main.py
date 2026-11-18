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
from fastapi.responses import FileResponse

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
from app.report.structure import LEVEL_CN, SUGGESTION, compose_sections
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

    # 1. 构建 EvaluationContext（含图纸线形参数与驾驶仿真动态指标）
    ctx = EvaluationContext(
        road_grade=req.road_grade or "first_class",
        design_speed_kmh=req.design_speed_kmh or 80,
    )
    for field in ("curve_radius_m", "max_grade_pct", "vertical_curve_radius_m",
                  "cross_slope_pct", "sight_distance_m", "lane_width_m", "lane_count"):
        val = getattr(req, field, None)
        if val is not None:
            setattr(ctx, field, val)
    if req.simulation:
        sim = req.simulation
        ctx.avg_speed_kmh = sim.avg_speed_kmh
        ctx.max_speed_kmh = sim.max_speed_kmh
        ctx.over_speed_ratio = sim.over_speed_ratio
        ctx.min_ttc_sec = sim.min_ttc_sec
        ctx.headway_sec = sim.headway_sec
        ctx.lane_deviation_cm = sim.lane_deviation_cm
        ctx.lon_accel_ms2 = sim.lon_accel_ms2
        ctx.takeover_count = sim.takeover_count
        ctx.collision = sim.collision
        if sim.weather:
            ctx.weather = sim.weather
        if sim.traffic:
            ctx.traffic = sim.traffic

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

    # 5. 按 JTG B05-2015 十二章结构编排报告章节
    project_name = req.project_name or req.name or f"安全评价 · {req.project_id[:8]}"
    sections = compose_sections(
        ctx=ctx,
        rule_results=rule_results,
        metrics=metrics,
        hazards=hazards,
        total_score=total_score,
        level=level,
        project_name=project_name,
        phase=req.phase,
    )

    # 6. 组装 SafetyReport
    report = SafetyReport(
        id=_new_id("sr"),
        project_id=req.project_id,
        project_name=project_name,
        phase=req.phase,
        compiler=req.compiler,
        name=req.name or project_name,
        run_id=req.run_id,
        drawing_ids=req.drawing_ids,
        generated_at=int(__import__("time").time() * 1000),
        level=level,
        total_score=total_score,
        metrics=metrics,
        summary=_compose_summary(total_score, level, grade, ctx.design_speed_kmh, hazards),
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
def export_report(report_id: str, format: str = "docx"):
    """导出 Word / PDF 报告（按 JTG B05-2015 十二章版式）

    同步函数：Playwright 同步 API 不能运行在事件循环线程中，交给线程池执行。
    """
    r = _reports.get(report_id)
    if not r:
        raise HTTPException(404, f"报告 {report_id} 不存在")

    fmt = (format or "docx").lower()
    out_dir = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "exports")

    if fmt == "docx":
        from app.report.docx_builder import build as build_docx
        path = build_docx(r, out_dir)
        media = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        filename = f"{r.name or '安全性评价报告'}_{r.id}.docx"
    elif fmt == "pdf":
        from app.report.pdf_builder import build as build_pdf
        path, note = build_pdf(r, out_dir)
        if not path:
            raise HTTPException(503, note)
        media = "application/pdf"
        filename = f"{r.name or '安全性评价报告'}_{r.id}.pdf"
    else:
        raise HTTPException(400, f"不支持的导出格式: {format}")

    r.audit_chain.append(AuditEntry(
        actor="system", action="export",
        ts=int(__import__("time").time() * 1000),
        comment=f"导出 {fmt.upper()}",
    ))
    r.pdf_url = path if fmt == "pdf" else r.pdf_url
    r.docx_url = path if fmt == "docx" else r.docx_url

    return FileResponse(path, media_type=media, filename=filename)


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
            suggestion=SUGGESTION.get(
                rr.rule_id,
                f"对照 {rr.spec_ref} 进行整改；建议由工程师结合实地情况制定方案",
            ),
            location={
                "chainageStart": evidence.chainage if evidence else None,
                "lon": evidence.lon if evidence else None,
                "lat": evidence.lat if evidence else None,
            } if evidence else None,
            rule_refs=[rr.rule_id],
        ))
    return hazards


def _compose_summary(
    total: float,
    level: str,
    grade: RoadGrade,
    speed: int,
    hazards: list[HazardPoint] | None = None,
) -> str:
    level_cn = LEVEL_CN.get(level, level)
    bad = len(hazards or [])
    tail = f"共识别风险点 {bad} 处，主要问题及建议措施见第 12.9 节。" if bad else "本次评价未发现突出问题。"
    return (
        f"本报告依据《公路项目安全性评价规范》（JTG B05—2015）对 {grade}（设计速度 {speed} km/h）"
        f"进行安全性评价，综合评价得分 {total:.1f} 分（百分制），安全等级为“{level_cn}”。"
        f"共执行规则 {len(RuleRegistry.filter_by_grade(grade))} 条，{tail}"
    )


if __name__ == "__main__":
    import uvicorn
    port = int(os.environ.get("SAFETY_SERVICE_PORT", "8849"))
    uvicorn.run("app.main:app", host="0.0.0.0", port=port, reload=True)
