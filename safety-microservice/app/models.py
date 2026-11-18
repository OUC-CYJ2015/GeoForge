"""安全评价微服务 pydantic 模型 —— 与前端 types.ts 对齐"""

from __future__ import annotations
from typing import Any, Optional, Literal
from pydantic import BaseModel, Field, ConfigDict


# —— 枚举 ——

RoadGrade = Literal["expressway", "first_class", "urban_main", "urban_secondary", "rural_secondary"]
SafetyLevel = Literal["excellent", "good", "average", "poor", "critical"]
ReportStatus = Literal["draft", "submitted", "reviewing", "approved", "rejected"]
Severity = Literal["low", "medium", "high", "critical"]


# —— 规则引擎输入上下文 ——

class EvidenceItem(BaseModel):
    chainage: str                              # K128+300 ~ K128+520
    lon: Optional[float] = None
    lat: Optional[float] = None
    detail: str = ""


class RuleResult(BaseModel):
    model_config = ConfigDict(arbitrary_types_allowed=True, populate_by_name=True)

    rule_id: str
    spec_ref: str
    is_pass: bool = Field(alias="pass")          # JSON 用 "pass"，Python 内部用 is_pass
    actual: Optional[float] = None
    required: Optional[float] = None
    score: float                                # 0-100
    evidence: list[EvidenceItem] = Field(default_factory=list)

    @property
    def pass_ok(self) -> bool:
        return self.is_pass


class EvaluationContext(BaseModel):
    """规则引擎所有输入的聚合"""
    model_config = ConfigDict(arbitrary_types_allowed=True)

    road_grade: RoadGrade = "first_class"
    design_speed_kmh: int = 80
    weather: str = "clear"                      # clear/cloudy/rain/snow/fog/night
    traffic: str = "medium"                     # light/medium/heavy

    # 从图纸提取的参数（可选）
    curve_radius_m: Optional[float] = None      # 代表性平曲线半径
    max_grade_pct: Optional[float] = None       # 最大纵坡 %
    vertical_curve_radius_m: Optional[float] = None
    cross_slope_pct: Optional[float] = None      # 超高/横坡
    sight_distance_m: Optional[float] = None
    lane_width_m: Optional[float] = None
    lane_count: Optional[int] = None

    # 仿真运行指标（可选，仅关联 runId 时有）
    avg_speed_kmh: Optional[float] = None
    max_speed_kmh: Optional[float] = None
    over_speed_ratio: Optional[float] = None
    min_ttc_sec: Optional[float] = None
    headway_sec: Optional[float] = None
    lane_deviation_cm: Optional[float] = None
    lon_accel_ms2: Optional[float] = None
    takeover_count: Optional[int] = None
    collision: Optional[bool] = None


# —— 分项指标打分 & 风险点 ——

class SafetyMetricScore(BaseModel):
    key: str
    label: str
    score: float
    weight: float
    note: str = ""


class HazardPoint(BaseModel):
    id: str = ""
    title: str = ""
    category: str = ""
    severity: Severity = "medium"
    description: str = ""
    suggestion: Optional[str] = None
    location: Optional[dict[str, Any]] = None
    rule_refs: list[str] = Field(default_factory=list)


# —— 审计链 & 章节 ——

class AuditEntry(BaseModel):
    actor: str = "system"
    action: str = "create"
    ts: int = 0
    refs: list[str] = Field(default_factory=list)
    comment: Optional[str] = None


class ReportTable(BaseModel):
    """报告中的表格（如核查一览表、主要问题及建议措施表）"""
    caption: str = ""                     # 表题，如 "表6.1.2-1 圆曲线半径核查表"
    headers: list[str] = Field(default_factory=list)
    rows: list[list[str]] = Field(default_factory=list)
    widths_cm: Optional[list[float]] = None


class ReportSection(BaseModel):
    section_no: str = ""                  # 1 / 1.1 / 1.3.1；附件等不编号章节留空
    title: str = ""
    body: str = ""                        # 纯文本段落，段落之间用 \n 分隔
    auto_generated: bool = True
    source_rule_ids: list[str] = Field(default_factory=list)
    level: int = 1                        # 1=章 2=节 3=小节
    tables: list[ReportTable] = Field(default_factory=list)


# —— 完整安全报告 ——

class SafetyReport(BaseModel):
    model_config = ConfigDict(arbitrary_types_allowed=True, populate_by_name=True)

    # 基础
    id: str = ""
    project_id: str = Field(alias="projectId", default="")
    project_name: str = Field(alias="projectName", default="")
    phase: str = "初步设计阶段"
    compiler: str = "GeoForge 安全评价中心"
    name: str = ""
    run_id: Optional[str] = Field(alias="runId", default=None)
    drawing_ids: list[str] = Field(alias="drawingIds", default_factory=list)
    generated_at: int = Field(alias="generatedAt", default=0)

    # 评价结果
    level: SafetyLevel = "average"
    total_score: float = Field(alias="totalScore", default=60)
    metrics: list[SafetyMetricScore] = Field(default_factory=list)
    summary: str = ""
    hazards: list[HazardPoint] = Field(default_factory=list)

    # 状态机 & 版本
    status: ReportStatus = "draft"
    version: int = 1
    road_grade: RoadGrade = Field(alias="roadGrade", default="first_class")
    spec_version: str = Field(alias="specVersion", default="JTG_D20_2017")

    # 规则引擎证据链
    rule_results: list[RuleResult] = Field(alias="ruleResults", default_factory=list)

    # 章节 & 审计
    sections: list[ReportSection] = Field(default_factory=list)
    audit_chain: list[AuditEntry] = Field(alias="auditChain", default_factory=list)

    # 导出产物
    pdf_url: Optional[str] = Field(alias="pdfUrl", default=None)
    docx_url: Optional[str] = Field(alias="docxUrl", default=None)


# —— API 请求/响应 ——

class SimulationMetrics(BaseModel):
    """驾驶仿真模块回传的动态运行指标（对应 EvaluationContext 的仿真字段）"""
    model_config = ConfigDict(populate_by_name=True)

    avg_speed_kmh: Optional[float] = Field(alias="avgSpeedKmh", default=None)
    max_speed_kmh: Optional[float] = Field(alias="maxSpeedKmh", default=None)
    over_speed_ratio: Optional[float] = Field(alias="overSpeedRatio", default=None)
    min_ttc_sec: Optional[float] = Field(alias="minTtcSec", default=None)
    headway_sec: Optional[float] = Field(alias="headwaySec", default=None)
    lane_deviation_cm: Optional[float] = Field(alias="laneDeviationCm", default=None)
    lon_accel_ms2: Optional[float] = Field(alias="lonAccelMs2", default=None)
    takeover_count: Optional[int] = Field(alias="takeoverCount", default=None)
    collision: Optional[bool] = None
    weather: Optional[str] = None
    traffic: Optional[str] = None


class GenerateReportRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    project_id: str = Field(alias="projectId", default="")
    project_name: str = Field(alias="projectName", default="")
    phase: str = "初步设计阶段"
    compiler: str = "GeoForge 安全评价中心"
    run_id: Optional[str] = Field(alias="runId", default=None)
    drawing_ids: list[str] = Field(alias="drawingIds", default_factory=list)
    road_grade: Optional[RoadGrade] = Field(alias="roadGrade", default=None)
    design_speed_kmh: Optional[int] = Field(alias="designSpeedKmh", default=None)
    name: Optional[str] = None
    simulation: Optional[SimulationMetrics] = None
    # 图纸解析得到的线形参数（由 C++ 后端或前端上传）
    curve_radius_m: Optional[float] = Field(alias="curveRadiusM", default=None)
    max_grade_pct: Optional[float] = Field(alias="maxGradePct", default=None)
    vertical_curve_radius_m: Optional[float] = Field(alias="verticalCurveRadiusM", default=None)
    cross_slope_pct: Optional[float] = Field(alias="crossSlopePct", default=None)
    sight_distance_m: Optional[float] = Field(alias="sightDistanceM", default=None)
    lane_width_m: Optional[float] = Field(alias="laneWidthM", default=None)
    lane_count: Optional[int] = Field(alias="laneCount", default=None)


class UpdateReportRequest(BaseModel):
    """编辑报告 —— 支持修改章节 body、分项指标 score/weight、删除风险点等"""
    sections: Optional[list[ReportSection]] = None
    metrics: Optional[list[SafetyMetricScore]] = None
    hazards: Optional[list[HazardPoint]] = None
    summary: Optional[str] = None
    comment: Optional[str] = None


class StateTransitionRequest(BaseModel):
    actor: str = "system"
    comment: Optional[str] = None


class ApiResponse(BaseModel):
    ok: bool = True
    data: Optional[Any] = None
    error: Optional[dict[str, str]] = None
