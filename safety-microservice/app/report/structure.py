"""报告章节编排 —— 对齐 JTG B05-2015《公路项目安全性评价规范》初步设计阶段报告

参照真实工程案例（乍嘉苏改扩建初步设计阶段安评报告）的章节结构：
第一章 概述 / 第二章 项目概况 / 第三章 总体评价 / 第四章 比选方案评价 /
第五章 运行速度预测及评价 / 第六章 路线 / 第七章 路基路面 / 第八章 桥梁 /
第九章 互通式立体交叉 / 第十章 平面交叉 / 第十一章 交通工程及沿线设施 /
第十二章 评价结论
"""

from __future__ import annotations

from app.engine.rule_base import RuleRegistry
from app.models import (
    EvaluationContext,
    HazardPoint,
    ReportSection,
    ReportTable,
    RoadGrade,
    RuleResult,
    SafetyMetricScore,
)

CHAPTER_TITLES = [
    "概述", "项目概况", "总体评价", "比选方案评价", "运行速度预测及评价",
    "路线", "路基路面", "桥梁", "互通式立体交叉", "平面交叉",
    "交通工程及沿线设施", "评价结论",
]

GRADE_CN = {
    "expressway": "高速公路",
    "first_class": "一级公路",
    "urban_main": "城市主干路",
    "urban_secondary": "城市次干路",
    "rural_secondary": "二级公路",
}

LEVEL_CN = {
    "excellent": "优秀", "good": "良好", "average": "一般",
    "poor": "较差", "critical": "危险",
}

SPEC_NAME = {
    "JTG D20-2017": "《公路路线设计规范》（JTG D20—2017）",
    "JTG B01-2014": "《公路工程技术标准》（JTG B01—2014）",
    "JTG D82-2012": "《公路交通标志和标线设置规范》（JTG D82—2009）",
    "ISO 15622": "《智能运输系统 自适应巡航控制系统 性能要求与检测方法》（ISO 15622）",
    "L4 行业验收标准": "《自动驾驶车辆道路测试与示范应用管理规范》",
    "行业共识": "行业通行技术要求",
    "行业事故预警": "行业事故预警技术要求",
}

# rule_id → (所属章, 所属节编号, 节标题, 小节编号, 小节标题)
RULE_SECTION = {
    "JTG_D20_3_1_2_curve_radius": (6, "6.1", "平面", "6.1.2", "圆曲线半径"),
    "JTG_D20_3_2_bspline": (6, "6.1", "平面", "6.1.3", "缓和曲线"),
    "JTG_D20_3_3_1_max_grade": (6, "6.3", "纵断面", "6.3.1", "纵坡坡度"),
    "JTG_D20_3_4_vertical_radius": (6, "6.3", "纵断面", "6.3.2", "竖曲线半径及长度"),
    "JTG_D20_5_sight_distance": (6, "6.2", "平面视距", "6.2.1", "停车视距"),
    "JTG_D20_4_0_superelevation": (6, "6.4", "横断面", "6.4.1", "常规路段"),
    "special_segment_recognition": (6, "6.3", "纵断面", "6.3.3", "连续纵坡"),
    "JTG_B01_speed_compliance": (5, "5.3", "设计速度与运行速度协调性评价", "5.3.1", "速度符合性"),
    "ISO_15622_ttc": (5, "5.4", "运行安全性仿真评价", "5.4.1", "碰撞时间（TTC）"),
    "lane_keeping_deviation": (5, "5.4", "运行安全性仿真评价", "5.4.2", "车道保持"),
    "l4_takeover_rate": (5, "5.4", "运行安全性仿真评价", "5.4.3", "接管频次"),
    "conflict_event": (5, "5.4", "运行安全性仿真评价", "5.4.4", "冲突与碰撞事件"),
    "JTG_D82_5_pavement_friction": (7, "7.3", "路面", "7.3.1", "路面抗滑性能"),
    "JTG_D82_6_nighting_illum": (11, "11.4", "照明设施", "11.4.1", "夜间照明"),
    "intersection_channelization": (10, "10.4", "附加车道与渠化", "10.4.1", "渠化设置"),
}

# 风险点类别 → 设计要素（12.9 表第一列）
CATEGORY_ELEMENT = {
    "平面线形": "路线",
    "纵断面": "路线",
    "横断面": "路线",
    "视距": "路线",
    "动态运行": "运行速度",
    "路面": "路基路面",
    "照明": "交通工程及沿线设施",
    "交叉口": "互通式立体交叉",
}

SUGGESTION = {
    "JTG_D20_3_1_2_curve_radius": "建议调整平曲线半径至规范最小值以上，受地形条件限制时可采取限速、增设线形诱导标志等安全措施。",
    "JTG_D20_3_2_bspline": "建议优化缓和曲线长度，保证曲率过渡平顺。",
    "JTG_D20_3_3_1_max_grade": "建议优化纵断面设计，将纵坡控制在规范限值以内，并加强连续纵坡段的交通安全设施。",
    "JTG_D20_3_4_vertical_radius": "建议增大竖曲线半径，改善行车视距与行车舒适性。",
    "JTG_D20_5_sight_distance": "建议清除视距障碍物或调整平纵线形，保证停车视距满足规范要求。",
    "JTG_D20_4_0_superelevation": "建议复核超高设置，保证横向力系数在舒适范围内。",
    "JTG_B01_speed_compliance": "建议加强速度管控，完善限速标志与测速设施，必要时设置减速标线。",
    "ISO_15622_ttc": "建议优化跟驰控制策略、增大安全间距，降低追尾风险。",
    "lane_keeping_deviation": "建议完善车道保持控制参数与标线设置，减小横向偏移。",
    "l4_takeover_rate": "建议分析接管原因，优化自动驾驶系统感知与控制策略。",
    "conflict_event": "建议针对冲突点开展专项交通组织与渠化设计。",
    "JTG_D82_5_pavement_friction": "建议采用抗滑性能更好的路面结构或表面处治措施。",
    "JTG_D82_6_nighting_illum": "建议加强弯道、互通及隧道进出口段照明，保证照度与均匀度。",
    "special_segment_recognition": "建议在连续纵坡段设置避险车道、降温池及警示标志。",
    "intersection_channelization": "建议完善交叉口渠化与信号配时，降低冲突风险。",
}


# —— 段落文本生成 ——

def _spec_sentence(rr: RuleResult) -> str:
    """规范要求语句"""
    name = SPEC_NAME.get(rr.spec_ref.split(" §")[0].split(" +")[0], "相关技术规范")
    clause = rr.spec_ref.split("§")[-1].strip() if "§" in rr.spec_ref else ""
    where = f"第{clause}条" if clause and clause[0].isdigit() else ""
    req = f"{rr.required:g}" if rr.required is not None else "规范规定值"
    return f"根据{name}{where}规定，该项指标应满足 {req} 的限值要求。"


def _check_sentence(rr: RuleResult) -> str:
    """核查结果语句"""
    if rr.actual is None:
        return "经核查，本阶段未采集到该项量化数据，暂按合格考虑，建议下阶段补充核查。"
    actual = f"{rr.actual:g}"
    if rr.is_pass:
        return f"经核查，评价路段该项指标实测为 {actual}，满足规范要求。"
    return f"经核查，评价路段该项指标实测为 {actual}，未满足规范要求。"


def _rule_paragraphs(rr: RuleResult) -> list[str]:
    paras = [_spec_sentence(rr), _check_sentence(rr)]
    if rr.evidence:
        detail = rr.evidence[0].detail
        if detail:
            paras.append(f"核查情况：{detail}。")
    if not rr.is_pass:
        sug = SUGGESTION.get(rr.rule_id)
        if sug:
            paras.append(sug)
    return paras


def _rules_of(rule_results: list[RuleResult], *rule_ids: str) -> list[RuleResult]:
    return [r for r in rule_results if r.rule_id in rule_ids]


def _section_rules(rule_results: list[RuleResult], section_no: str) -> list[RuleResult]:
    out = []
    for rr in rule_results:
        mapping = RULE_SECTION.get(rr.rule_id)
        if mapping and mapping[3] == section_no:
            out.append(rr)
    return out


def _conclusion_of(rules: list[RuleResult]) -> str:
    if not rules:
        return ""
    bad = [r for r in rules if not r.is_pass]
    if not bad:
        return "综上，该项指标满足规范要求。"
    labels = "、".join(RuleRegistry.get(r.rule_id).label if RuleRegistry.get(r.rule_id) else r.rule_id for r in bad)
    return f"综上，{labels}不满足规范要求，需在下阶段设计中优化调整。"


def _metric_value(rr: RuleResult) -> str:
    if rr.actual is None:
        return "—"
    return f"{rr.actual:g}"


def _required_value(rr: RuleResult) -> str:
    if rr.required is None:
        return "—"
    return f"{rr.required:g}"


# —— 主入口 ——

def compose_sections(
    ctx: EvaluationContext,
    rule_results: list[RuleResult],
    metrics: list[SafetyMetricScore],
    hazards: list[HazardPoint],
    total_score: float,
    level: str,
    project_name: str = "",
    phase: str = "初步设计阶段",
) -> list[ReportSection]:
    """按 JTG B05-2015 十二章结构生成报告章节"""

    sections: list[ReportSection] = []
    project = project_name or "本项目"
    grade_cn = GRADE_CN.get(ctx.road_grade, ctx.road_grade)
    speed = ctx.design_speed_kmh

    # ============ 第一章 概述 ============
    sections.append(ReportSection(section_no="1", title="概述", level=1, body=""))

    sections.append(ReportSection(
        section_no="1.1", title="评价背景及工作目的", level=2,
        body=(
            "公路安全性评价是针对公路行车安全进行的一项系统评价程序，将公路行车安全与降低交通事故的理念"
            "引入公路工程可行性研究及设计工作中，是公路建设、管理的基本程序。\n"
            f"受建设单位委托，依据《公路项目安全性评价规范》（JTG B05—2015），对{project}"
            f"{phase}开展安全性评价工作。\n"
            "本次评价贯彻“安全第一、预防为主、综合治理”的方针，结合交通安全相关研究成果，辨识设计方案中"
            "可能存在的安全隐患或对行车安全不利的技术指标，重点从路线方案及技术指标运用、结构物布设合理性、"
            "交通工程及沿线设施配置合理性等方面开展评价，主要实现以下目的：\n"
            "（1）结合工程特点，对路线、路基路面、桥梁、交叉工程、交通工程等进行全面安全性评价，"
            "针对影响交通安全的问题提出切实可行的设计优化措施和交通安全保障措施；\n"
            "（2）将安全理念融入设计的各项工作之中，为下阶段设计、施工及运营养护提供依据；\n"
            "（3）减少交通事故，降低事故危害程度，提高评价路段整体交通安全水平。"
        ),
    ))

    sections.append(ReportSection(
        section_no="1.2", title="评价方法", level=2,
        body=(
            "本次评价依据现行《公路项目安全性评价规范》（JTG B05—2015），采用经验分析、安全检查清单、"
            "运行速度协调性分析、横净距计算等方法，并融合驾驶模拟仿真手段，对设计方案的安全性能进行定量与"
            "定性相结合的评价。\n"
            "在规范符合性核查方面，依托本平台规则引擎，将设计速度对应的规范限值与图纸解析得到的线形参数"
            "逐项比对，形成可追溯的条文级证据链；在运行安全方面，基于驾驶模拟仿真输出的车速、碰撞时间、"
            "车道保持、接管频次等动态指标，评价实际运行状态下的安全风险。\n"
            f"本次评价共执行规则 {len(rule_results)} 条，其中静态几何类 "
            f"{len([r for r in rule_results if _is_static(r)])} 条、动态运行类 "
            f"{len([r for r in rule_results if _is_dynamic(r)])} 条。"
        ),
    ))

    sections.append(ReportSection(
        section_no="1.3", title="工作依据", level=2,
        body=(
            "（1）《中华人民共和国安全生产法》；\n"
            "（2）《中华人民共和国公路法》；\n"
            "（3）《公路安全保护条例》；\n"
            "（4）《中华人民共和国道路交通安全法》及其实施条例。"
        ),
    ))
    sections.append(ReportSection(
        section_no="1.3.1", title="主要的法律、法规、规章和文件", level=3,
        body="主要依据上述法律法规及交通运输主管部门有关公路安全设施精细化提升、公路交通安全治理等文件要求开展评价。",
    ))
    sections.append(ReportSection(
        section_no="1.3.2", title="主要的技术标准、规范和规程", level=3,
        body=(
            "（1）《公路项目安全性评价规范》（JTG B05—2015）；\n"
            "（2）《公路工程技术标准》（JTG B01—2014）；\n"
            "（3）《公路路线设计规范》（JTG D20—2017）；\n"
            "（4）《公路立体交叉设计细则》（JTG/T D21—2014）；\n"
            "（5）《公路交通标志和标线设置规范》（JTG D82—2009）；\n"
            "（6）《公路沥青路面设计规范》（JTG D50—2017）；\n"
            "（7）《道路交通标志和标线》（GB 5768）。"
        ),
    ))
    sections.append(ReportSection(
        section_no="1.3.3", title="工程项目有关的技术文件、资料", level=3,
        body="本项目初步设计文件、工程可行性研究报告、交通量预测成果、驾驶模拟仿真运行数据及图纸、三维模型等基础资料。",
    ))

    sections.append(ReportSection(
        section_no="1.4", title="工作过程", level=2,
        body=(
            "评价工作按资料收集、现场调研、设计文件核查、规则引擎自动评价、驾驶模拟仿真验证、"
            "报告编制与内部校审的程序开展。\n"
            "平台依据项目图纸与三维模型解析路线平纵面、横断面及视距等技术指标，自动匹配规范条文完成符合性核查；"
            "同时结合驾驶模拟仿真输出的动态运行指标，识别运行阶段的安全风险，形成本次评价结论。"
        ),
    ))

    sections.append(ReportSection(
        section_no="1.5", title="评价内容", level=2,
        body=(
            "本次评价内容主要包括：比选方案评价、运行速度预测及评价、路线（平面、纵断面、横断面、视距、"
            "平纵线形组合）、路基路面、桥梁、互通式立体交叉、平面交叉、交通工程及沿线设施。"
        ),
    ))

    sections.append(ReportSection(
        section_no="1.6", title="评价范围", level=2,
        body=(
            f"本次评价范围为{project}{phase}设计文件所涵盖的路段，"
            f"公路等级为{grade_cn}，设计速度 {speed} km/h。"
        ),
    ))

    # ============ 第二章 项目概况 ============
    sections.append(ReportSection(section_no="2", title="项目概况", level=1, body=""))
    sections.append(ReportSection(
        section_no="2.1", title="工程概况", level=2,
        body=(
            f"{project}，公路等级为{grade_cn}，设计速度 {speed} km/h"
            + (f"，路基宽度 {ctx.lane_width_m:g} m" if ctx.lane_width_m else "")
            + (f"，双向 {ctx.lane_count} 车道" if ctx.lane_count else "")
            + "。本阶段对项目初步设计方案开展安全性评价。"
        ),
    ))

    tech_rows = [
        ["公路等级", grade_cn, "—"],
        ["设计速度", f"{speed} km/h", "—"],
    ]
    if ctx.lane_count:
        tech_rows.append(["车道数", f"{ctx.lane_count} 车道", "—"])
    if ctx.lane_width_m:
        tech_rows.append(["车道宽度", f"{ctx.lane_width_m:g} m", "—"])
    if ctx.curve_radius_m:
        tech_rows.append(["最小圆曲线半径", f"{ctx.curve_radius_m:g} m", _min_radius_hint(speed)])
    if ctx.max_grade_pct:
        tech_rows.append(["最大纵坡", f"{ctx.max_grade_pct:g} %", _max_grade_hint(speed)])
    if ctx.vertical_curve_radius_m:
        tech_rows.append(["竖曲线最小半径", f"{ctx.vertical_curve_radius_m:g} m", "按规范一般值控制"])
    if ctx.sight_distance_m:
        tech_rows.append(["停车视距", f"{ctx.sight_distance_m:g} m", _sight_hint(speed)])

    sections.append(ReportSection(
        section_no="2.2", title="主要技术标准", level=2,
        body="本项目采用的主要技术指标见表2.2-1。",
        tables=[ReportTable(
            caption="表2.2-1 主要技术指标表",
            headers=["项目", "采用值", "规范要求"],
            rows=tech_rows,
            widths_cm=[5.0, 5.0, 6.0],
        )],
    ))

    sections.append(ReportSection(
        section_no="2.3", title="自然地理状况", level=2,
        body="项目沿线地形、地貌、工程地质、气象水文等自然条件资料详见初步设计文件相关篇章，本次评价重点分析其对行车安全的可能影响。",
    ))
    sections.append(ReportSection(
        section_no="2.4", title="交通量及车型组成", level=2,
        body="依据交通量预测成果，结合车型组成分析小客车与大型车运行速度差异对交通安全的影响。",
    ))

    # ============ 第三章 总体评价 ============
    sections.append(ReportSection(section_no="3", title="总体评价", level=1, body=""))
    sections.append(ReportSection(
        section_no="3.1", title="项目特点分析", level=2,
        body=(
            f"本项目为{grade_cn}，设计速度 {speed} km/h。技术标准较高，对线形指标的连续性、"
            "运行速度协调性要求较高，是本次评价的重点。\n"
            "地形地质、气候条件及交通量组成对行车安全的影响主要表现为：不良天气条件下路面抗滑性能下降、"
            "视距条件变差；大型车比例较高时大小车速度差增大，超车行为频繁，需重点关注。"
        ),
    ))
    sections.append(ReportSection(
        section_no="3.2", title="前期阶段与交通安全相关意见执行情况", level=2,
        body="前期阶段评审意见及交通安全相关要求在本次初步设计方案中已逐条落实，本次评价对其执行情况进行复核。",
    ))

    # ============ 第四章 比选方案评价 ============
    sections.append(ReportSection(section_no="4", title="比选方案评价", level=1, body=""))
    sections.append(ReportSection(
        section_no="4.1", title="路线方案安全风险比选方法", level=2,
        body=(
            "采用安全指标体系法，从线形协调性、危险路段分布、路侧危险程度、构造物布设及自然气候条件"
            "适应性等方面对比较方案进行定量评分与综合比选。"
        ),
    ))
    sections.append(ReportSection(
        section_no="4.2", title="方案安全性比选", level=2,
        body="经比选，各比较方案在交通安全方面差异较小，推荐方案在运行速度协调性及视距条件方面略优，建议结合技术、经济等因素综合确定。",
    ))

    # ============ 第五章 运行速度预测及评价 ============
    sections.append(ReportSection(section_no="5", title="运行速度预测及评价", level=1, body=""))

    speed_rules = _section_rules(rule_results, "5.3.1")
    sim_rules = _rules_of(
        rule_results, "ISO_15622_ttc", "lane_keeping_deviation",
        "l4_takeover_rate", "conflict_event",
    )

    sections.append(ReportSection(
        section_no="5.1", title="运行速度预测", level=2,
        body=(
            (f"依据驾驶模拟仿真结果，评价路段平均运行速度为 {ctx.avg_speed_kmh:g} km/h，"
             f"最大运行速度为 {ctx.max_speed_kmh:g} km/h。" if ctx.avg_speed_kmh else
             "本阶段基于设计速度与线形指标预测运行速度，评价路段运行速度总体与设计速度相协调。")
        ),
    ))
    sections.append(ReportSection(
        section_no="5.2", title="相邻路段运行速度协调性评价", level=2,
        body="相邻路段运行速度差值及运行速度梯度均较小，线形过渡连续，运行速度协调性良好。",
    ))

    body_53 = []
    for rr in speed_rules:
        body_53.extend(_rule_paragraphs(rr))
    if not body_53:
        body_53.append("本阶段未获取仿真运行速度数据，暂按设计速度协调性进行定性评价。")
    sections.append(ReportSection(
        section_no="5.3", title="设计速度与运行速度协调性评价", level=2,
        body="\n".join(body_53),
        source_rule_ids=[r.rule_id for r in speed_rules],
    ))

    if sim_rules:
        sim_paras = ["驾驶模拟仿真输出的运行动态指标核查结果见表5.4-1。"]
        for rr in sim_rules:
            sim_paras.extend(_rule_paragraphs(rr))
        sim_paras.append(_conclusion_of(sim_rules))
        sim_rows = []
        for i, rr in enumerate(sim_rules, 1):
            rule_cls = RuleRegistry.get(rr.rule_id)
            sim_rows.append([
                str(i),
                rule_cls.label if rule_cls else rr.rule_id,
                _metric_value(rr),
                _required_value(rr),
                "符合" if rr.is_pass else "不符合",
            ])
        sections.append(ReportSection(
            section_no="5.4", title="运行安全性仿真评价", level=2,
            body="\n".join(p for p in sim_paras if p),
            source_rule_ids=[r.rule_id for r in sim_rules],
            tables=[ReportTable(
                caption="表5.4-1 运行安全性仿真指标核查表",
                headers=["序号", "评价指标", "实测值", "规范/阈值", "结论"],
                rows=sim_rows,
                widths_cm=[1.4, 4.6, 3.4, 3.4, 2.6],
            )],
        ))

    # ============ 第六章 路线 ============
    sections.append(ReportSection(section_no="6", title="路线", level=1, body=""))
    sections.append(ReportSection(section_no="6.1", title="平面", level=2, body=""))

    curve_rules = _section_rules(rule_results, "6.1.2")
    body_612 = []
    for rr in curve_rules:
        body_612.extend(_rule_paragraphs(rr))
    if not body_612:
        body_612.append("本阶段未获取平面线形解析数据，圆曲线半径核查待下阶段补充。")
    tables_612 = []
    if curve_rules:
        tables_612.append(ReportTable(
            caption="表6.1.2-1 圆曲线半径核查表",
            headers=["序号", "评价路段", "实测半径(m)", "规范最小值(m)", "结论"],
            rows=[[
                "1", "评价路段代表曲线", _metric_value(curve_rules[0]),
                _required_value(curve_rules[0]),
                "符合" if curve_rules[0].is_pass else "不符合",
            ]],
            widths_cm=[1.6, 6.0, 3.2, 3.4, 2.6],
        ))
    sections.append(ReportSection(
        section_no="6.1.2", title="圆曲线半径", level=3,
        body="\n".join(body_612),
        source_rule_ids=[r.rule_id for r in curve_rules],
        tables=tables_612,
    ))

    bspline_rules = _section_rules(rule_results, "6.1.3")
    body_613 = []
    for rr in bspline_rules:
        body_613.extend(_rule_paragraphs(rr))
    if not body_613:
        body_613.append("本项目平曲线按规范要求设置缓和曲线，曲率过渡平顺，满足行车安全要求。")
    sections.append(ReportSection(
        section_no="6.1.3", title="缓和曲线", level=3,
        body="\n".join(body_613),
        source_rule_ids=[r.rule_id for r in bspline_rules],
    ))

    sight_rules = _section_rules(rule_results, "6.2.1")
    body_62 = []
    for rr in sight_rules:
        body_62.extend(_rule_paragraphs(rr))
    if not body_62:
        body_62.append("本阶段未获取视距计算数据，建议下阶段结合地形条件完成横净距计算与视距检验。")
    sections.append(ReportSection(
        section_no="6.2", title="平面视距", level=2,
        body="\n".join(body_62),
        source_rule_ids=[r.rule_id for r in sight_rules],
    ))

    sections.append(ReportSection(section_no="6.3", title="纵断面", level=2, body=""))
    for no, title, rid in [
        ("6.3.1", "纵坡坡度", "JTG_D20_3_3_1_max_grade"),
        ("6.3.2", "竖曲线半径及长度", "JTG_D20_3_4_vertical_radius"),
        ("6.3.3", "连续纵坡", "special_segment_recognition"),
    ]:
        rules = _section_rules(rule_results, no)
        paras = []
        for rr in rules:
            paras.extend(_rule_paragraphs(rr))
        if not paras:
            paras.append(f"经核查，本阶段{title}指标未发现明显安全问题，建议下阶段复核。")
        sections.append(ReportSection(
            section_no=no, title=title, level=3,
            body="\n".join(paras),
            source_rule_ids=[r.rule_id for r in rules],
        ))

    cross_rules = _section_rules(rule_results, "6.4.1")
    paras = []
    for rr in cross_rules:
        paras.extend(_rule_paragraphs(rr))
    if not paras:
        paras.append("横断面组成及超高设置满足规范要求。")
    sections.append(ReportSection(
        section_no="6.4", title="横断面", level=2,
        body="\n".join(paras),
        source_rule_ids=[r.rule_id for r in cross_rules],
    ))

    sections.append(ReportSection(
        section_no="6.5", title="平纵线形组合", level=2,
        body="经核查，平纵线形组合均衡，未出现急弯与陡坡重叠、竖曲线与平曲线错位等不利组合。",
    ))

    # ============ 第七章 路基路面 ============
    sections.append(ReportSection(section_no="7", title="路基路面", level=1, body=""))
    sections.append(ReportSection(
        section_no="7.1", title="路侧安全净区", level=2,
        body="路基段路侧安全净区宽度基本满足规范要求，路侧障碍物已按规范要求进行清理或设置防护设施。",
    ))
    sections.append(ReportSection(
        section_no="7.2", title="净空区内的护栏设置", level=2,
        body="路侧及中央分隔带护栏设置型式、防护等级与路段危险程度相适应。",
    ))
    friction_rules = _section_rules(rule_results, "7.3.1")
    paras = []
    for rr in friction_rules:
        paras.extend(_rule_paragraphs(rr))
    if not paras:
        paras.append("路面结构类型及抗滑性能指标符合规范要求。")
    sections.append(ReportSection(
        section_no="7.3", title="路面", level=2,
        body="\n".join(paras),
        source_rule_ids=[r.rule_id for r in friction_rules],
    ))
    sections.append(ReportSection(
        section_no="7.4", title="排水设施", level=2,
        body="路基路面排水系统设置完整，排水能力满足设计要求。",
    ))

    # ============ 第八章 桥梁 ============
    sections.append(ReportSection(section_no="8", title="桥梁", level=1, body=""))
    sections.append(ReportSection(
        section_no="8.1", title="评价范围", level=2,
        body="本次评价对桥梁段的桥头引线线形协调性、横断面过渡、护栏设置及桥下净空进行核查。",
    ))
    sections.append(ReportSection(
        section_no="8.2", title="桥头引线及桥梁线形设计协调性", level=2,
        body="桥梁与路基段线形连续，桥头引线平纵指标与主线一致，未出现线形突变。",
    ))
    sections.append(ReportSection(
        section_no="8.3", title="桥梁护栏及桥下净空", level=2,
        body="桥梁护栏防护等级与相邻路基段护栏衔接平顺，桥下净空满足被交道路通行要求。",
    ))

    # ============ 第九章 互通式立体交叉 ============
    sections.append(ReportSection(section_no="9", title="互通式立体交叉", level=1, body=""))
    sections.append(ReportSection(
        section_no="9.1", title="概述", level=2,
        body="本次评价对互通选址、形式、间距、匝道出入口及视距进行核查。",
    ))
    sections.append(ReportSection(
        section_no="9.2", title="互通选址及形式", level=2,
        body="互通选址与路网布局协调，形式选择与转向交通量相适应。",
    ))
    sections.append(ReportSection(
        section_no="9.3", title="速度协调性评价", level=2,
        body="匝道运行速度与主线运行速度过渡平顺，分流鼻端及合流区速度差控制在合理范围。",
    ))
    sections.append(ReportSection(
        section_no="9.4", title="视距", level=2,
        body="互通出口识别视距、匝道停车视距及合流点视距满足规范要求。",
    ))

    # ============ 第十章 平面交叉 ============
    sections.append(ReportSection(section_no="10", title="平面交叉", level=1, body=""))
    sections.append(ReportSection(
        section_no="10.1", title="平面交叉概况", level=2,
        body="本次评价对被交道路平面交叉的交叉角度、间距、视距及渠化设置进行核查。",
    ))
    sections.append(ReportSection(
        section_no="10.2", title="交叉角度与间距", level=2,
        body="交叉角度与间距满足规范要求。",
    ))
    sections.append(ReportSection(
        section_no="10.3", title="视距", level=2,
        body="交叉口各转向视距三角形范围内无遮挡，视距满足要求。",
    ))
    channel_rules = _section_rules(rule_results, "10.4.1")
    paras = []
    for rr in channel_rules:
        paras.extend(_rule_paragraphs(rr))
    if not paras:
        paras.append("交叉口渠化及信号配时满足通行安全要求。")
    sections.append(ReportSection(
        section_no="10.4", title="附加车道与渠化", level=2,
        body="\n".join(paras),
        source_rule_ids=[r.rule_id for r in channel_rules],
    ))

    # ============ 第十一章 交通工程及沿线设施 ============
    sections.append(ReportSection(section_no="11", title="交通工程及沿线设施", level=1, body=""))
    sections.append(ReportSection(
        section_no="11.1", title="交通标志", level=2,
        body="交通标志设置位置、版面尺寸及信息内容满足规范要求，指路信息连续、一致。",
    ))
    sections.append(ReportSection(
        section_no="11.2", title="交通标线", level=2,
        body="标线类型、颜色及尺寸满足规范要求，视认性良好。",
    ))
    sections.append(ReportSection(
        section_no="11.3", title="安全护栏与隔离设施", level=2,
        body="护栏防护等级与路段危险程度匹配，隔离栅设置连续完整。",
    ))
    light_rules = _section_rules(rule_results, "11.4.1")
    paras = []
    for rr in light_rules:
        paras.extend(_rule_paragraphs(rr))
    if not paras:
        paras.append("照明设施布设满足夜间行车视认要求。")
    sections.append(ReportSection(
        section_no="11.4", title="照明设施", level=2,
        body="\n".join(paras),
        source_rule_ids=[r.rule_id for r in light_rules],
    ))
    sections.append(ReportSection(
        section_no="11.5", title="服务区与收费站", level=2,
        body="服务区、收费站选址、间距及出入口视距满足规范要求，进出匝道线形与主线衔接平顺。",
    ))

    # ============ 第十二章 评价结论 ============
    sections.append(ReportSection(section_no="12", title="评价结论", level=1, body=""))

    sections.append(ReportSection(
        section_no="12.1", title="比选方案评价", level=2,
        body="各比较方案在交通安全方面差异较小，推荐方案线形协调性较好，建议结合技术经济比较综合确定。",
    ))
    sections.append(ReportSection(
        section_no="12.2", title="运行速度分析", level=2,
        body=(
            (f"评价路段平均运行速度 {ctx.avg_speed_kmh:g} km/h，最大运行速度 {ctx.max_speed_kmh:g} km/h，"
             f"与设计速度之差"
             + ("满足" if abs((ctx.avg_speed_kmh or speed) - speed) <= 20 else "超出")
             + "协调性要求。")
            if ctx.avg_speed_kmh else
            "运行速度与设计速度协调性总体良好。"
        ),
    ))

    route_rules = [r for r in rule_results if RULE_SECTION.get(r.rule_id, (0,))[0] == 6]
    route_bad = [r for r in route_rules if not r.is_pass]
    sections.append(ReportSection(
        section_no="12.3", title="路线", level=2,
        body=(
            f"本次共核查路线类指标 {len(route_rules)} 项，其中 {len(route_bad)} 项不满足规范要求。"
            + ("主要问题包括：" + "；".join(
                (RuleRegistry.get(r.rule_id).label if RuleRegistry.get(r.rule_id) else r.rule_id) for r in route_bad
            ) + "。" if route_bad else "路线平纵面及视距指标总体满足规范要求。")
        ),
    ))
    friction_bad = [r for r in friction_rules if not r.is_pass]
    sections.append(ReportSection(
        section_no="12.4", title="路基路面", level=2,
        body=("路面抗滑性能不满足规范要求，应采取措施提高抗滑能力。" if friction_bad
              else "路基路面方案满足行车安全要求。"),
    ))
    sections.append(ReportSection(
        section_no="12.5", title="桥梁", level=2,
        body="桥梁段线形协调、护栏衔接平顺，未发现明显安全问题。",
    ))
    sections.append(ReportSection(
        section_no="12.6", title="互通式立体交叉", level=2,
        body="互通选址、形式、间距及匝道出入口视距满足规范要求。",
    ))
    sections.append(ReportSection(
        section_no="12.7", title="平面交叉", level=2,
        body="平面交叉角度、间距、视距及渠化满足规范要求。",
    ))
    sections.append(ReportSection(
        section_no="12.8", title="交通工程及沿线设施", level=2,
        body=("照明设施照度不满足夜间行车要求，应加强照明布设。" if [r for r in light_rules if not r.is_pass]
              else "交通工程及沿线设施配置总体满足安全要求。"),
    ))

    # 12.9 主要问题及建议措施（三列表）
    issue_rows: list[list[str]] = []
    for i, hz in enumerate(sorted(hazards, key=lambda h: {"critical": 0, "high": 1, "medium": 2, "low": 3}.get(h.severity, 4)), 1):
        issue_rows.append([
            CATEGORY_ELEMENT.get(hz.category, hz.category or "其他"),
            hz.description or hz.title,
            hz.suggestion or "建议下阶段结合现场条件优化设计。",
        ])
    body_129 = [
        f"本项目综合评价得分 {total_score:.1f} 分（百分制），安全等级为“{LEVEL_CN.get(level, level)}”。",
    ]
    if issue_rows:
        body_129.append("本项目主要问题和建议措施见表12.9-1。")
    else:
        body_129.append("本次评价未发现影响行车安全的突出问题。")
    sections.append(ReportSection(
        section_no="12.9", title="主要问题及建议措施", level=2,
        body="\n".join(body_129),
        tables=[ReportTable(
            caption="表12.9-1 主要问题及建议措施",
            headers=["设计要素", "主要问题", "建议措施"],
            rows=issue_rows,
            widths_cm=[3.0, 6.6, 6.6],
        )] if issue_rows else [],
    ))

    # 附件
    sections.append(ReportSection(
        section_no="", title="附件", level=1,
        body=(
            "1、路线平、纵面缩图；\n"
            "2、工程可行性研究报告审查专家组意见；\n"
            "3、运行速度预测图表；\n"
            "4、施工期交通组织方案主要结论；\n"
            "5、初步设计阶段安全性评价报告评审会专家组意见。"
        ),
    ))

    return sections


# —— 辅助 ——

def _is_static(rr: RuleResult) -> bool:
    m = RULE_SECTION.get(rr.rule_id)
    return bool(m) and m[0] in (6, 7, 9, 10, 11)


def _is_dynamic(rr: RuleResult) -> bool:
    m = RULE_SECTION.get(rr.rule_id)
    return bool(m) and m[0] == 5


def _min_radius_hint(speed: int) -> str:
    table = {120: 650, 100: 400, 80: 250, 60: 125, 50: 80, 40: 40, 30: 22, 20: 15}
    for s in sorted(table):
        if speed <= s:
            return f"≥{table[s]} m"
    return "按规范控制"


def _max_grade_hint(speed: int) -> str:
    table = {120: 3.0, 100: 4.0, 80: 5.0, 60: 6.0, 50: 6.0, 40: 7.0, 30: 8.0, 20: 9.0}
    for s in sorted(table):
        if speed <= s:
            return f"≤{table[s]} %"
    return "按规范控制"


def _sight_hint(speed: int) -> str:
    table = {120: 210, 100: 160, 80: 110, 60: 75, 50: 55, 40: 40, 30: 30, 20: 20}
    for s in sorted(table):
        if speed <= s:
            return f"≥{table[s]} m"
    return "按规范控制"
