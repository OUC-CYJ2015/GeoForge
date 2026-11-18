"""Word 报告生成器 —— python-docx

按 SafetyReport.sections 的章节结构组装 Word 文档。
封面 + 目录 + 8 章正文 + 附录，格式对齐公路安全评价行业惯例。
"""

from __future__ import annotations
import os
import time
from docx import Document
from docx.shared import Pt, Cm, RGBColor
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml.ns import qn
from app.models import SafetyReport


def _set_cn_font(run, font_name="宋体"):
    run.font.name = font_name
    rpr = run._element.get_or_add_rPr()
    rFonts = rpr.find(qn("w:rFonts"))
    if rFonts is None:
        from docx.oxml import OxmlElement
        rFonts = OxmlElement("w:rFonts")
        rpr.insert(0, rFonts)
    rFonts.set(qn("w:eastAsia"), font_name)


def build(safety_report: SafetyReport, output_dir: str = "./exports") -> str:
    """生成 Word 文件，返回绝对路径。"""
    os.makedirs(output_dir, exist_ok=True)
    filename = f"{safety_report.id}_report.docx"
    path = os.path.abspath(os.path.join(output_dir, filename))

    doc = Document()

    # —— 默认样式 ——
    style = doc.styles["Normal"]
    style.font.size = Pt(11)

    # —— 封面 ——
    for _ in range(4):
        doc.add_paragraph()
    title = doc.add_paragraph()
    title.alignment = WD_ALIGN_PARAGRAPH.CENTER
    run = title.add_run("公路安全性评价报告")
    run.font.size = Pt(28)
    run.font.bold = True
    run.font.color.rgb = RGBColor(0x1A, 0x5F, 0xA3)
    _set_cn_font(run, "黑体")

    doc.add_paragraph()
    sub = doc.add_paragraph()
    sub.alignment = WD_ALIGN_PARAGRAPH.CENTER
    run = sub.add_run(f"项目: {safety_report.name}")
    run.font.size = Pt(14)
    _set_cn_font(run, "宋体")

    doc.add_paragraph()
    grade = safety_report.road_grade
    summary_lines = [
        f"公路等级: {grade}",
        f"综合得分: {safety_report.total_score} / 100",
        f"安全等级: {safety_report.level}",
        f"评价依据: {safety_report.spec_version}",
        f"报告编号: GF-SR-{safety_report.id}",
        f"生成日期: {time.strftime('%Y-%m-%d', time.localtime())}",
    ]
    for line in summary_lines:
        p = doc.add_paragraph()
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        run = p.add_run(line)
        run.font.size = Pt(12)
        _set_cn_font(run)

    doc.add_page_break()

    # —— 目录（Word 域，需要在 Word 中按 F9 更新）——
    toc_title = doc.add_paragraph()
    toc_title.alignment = WD_ALIGN_PARAGRAPH.CENTER
    run = toc_title.add_run("目  录")
    run.font.size = Pt(18)
    run.font.bold = True
    _set_cn_font(run, "黑体")

    doc.add_paragraph('{ TOC \\o "1-3" \\h \\z \\u }')
    doc.add_paragraph()
    doc.add_page_break()

    # —— 正文章节 ——
    for section in safety_report.sections:
        h = doc.add_heading(f"{section.section_no}. {section.title}", level=1)
        for run in h.runs:
            _set_cn_font(run, "黑体")

        # body 是 Markdown 文本，简单转换：## → 二级标题，- → 列表
        lines = section.body.split("\n")
        for line in lines:
            line = line.strip()
            if not line:
                doc.add_paragraph()
                continue
            if line.startswith("### "):
                h2 = doc.add_heading(line[4:], level=2)
                for run in h2.runs:
                    _set_cn_font(run, "黑体")
            elif line.startswith("## "):
                h3 = doc.add_heading(line[3:], level=2)
                for run in h3.runs:
                    _set_cn_font(run, "黑体")
            elif line.startswith("- "):
                p = doc.add_paragraph(line[2:], style="List Bullet")
                for run in p.runs:
                    _set_cn_font(run)
            elif line.startswith("! "):
                # 风险点标记
                p = doc.add_paragraph(line[2:])
                for run in p.runs:
                    run.font.color.rgb = RGBColor(0xC0, 0x00, 0x00)
                    run.font.bold = True
                    _set_cn_font(run)
            else:
                p = doc.add_paragraph(line)
                for run in p.runs:
                    _set_cn_font(run)

    # —— 风险点汇总（嵌在第 7 章之后）——
    if safety_report.hazards:
        doc.add_page_break()
        h = doc.add_heading("风险点汇总（整改优先级）", level=1)
        for run in h.runs:
            _set_cn_font(run, "黑体")

        severity_order = {"critical": 0, "high": 1, "medium": 2, "low": 3}
        sorted_hazards = sorted(safety_report.hazards, key=lambda h: severity_order.get(h.severity, 4))
        for hz in sorted_hazards:
            label = {"critical": "⚠ 极危", "high": "◆ 高危", "medium": "● 中危", "low": "△ 低危"}.get(hz.severity, "?")
            p = doc.add_paragraph(f"{label} {hz.title}")
            for run in p.runs:
                run.font.bold = True
                _set_cn_font(run)
            if hz.location and hz.location.get("chainageStart"):
                p = doc.add_paragraph(f"  位置: {hz.location.get('chainageStart')} ~ {hz.location.get('chainageEnd')}", style="List Bullet")
                for run in p.runs:
                    _set_cn_font(run)
            if hz.suggestion:
                p = doc.add_paragraph(f"  建议: {hz.suggestion}", style="List Bullet")
                for run in p.runs:
                    _set_cn_font(run)

    # —— 审计链 ——
    if safety_report.audit_chain:
        doc.add_page_break()
        h = doc.add_heading("审计追溯", level=1)
        for run in h.runs:
            _set_cn_font(run, "黑体")
        for entry in safety_report.audit_chain:
            ts = time.strftime('%Y-%m-%d %H:%M', time.localtime(entry.ts / 1000))
            action_label = {"create": "创建", "edit": "编辑", "submit": "提交审批",
                            "approve": "审批通过", "reject": "驳回", "force_review": "强制重评",
                            "export": "导出"}.get(entry.action, entry.action)
            line = f"[{ts}] {entry.actor} · {action_label}"
            if entry.comment:
                line += f" — {entry.comment}"
            p = doc.add_paragraph(line)
            for run in p.runs:
                _set_cn_font(run)

    # —— 签章（draft 时水印）——
    if safety_report.status == "draft":
        p = doc.add_paragraph()
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        run = p.add_run("\n（未审批 · 仅供内部参考）")
        run.font.size = Pt(14)
        run.font.color.rgb = RGBColor(0xFF, 0x80, 0x00)
        run.font.bold = True
        _set_cn_font(run, "黑体")
    elif safety_report.status == "approved":
        p = doc.add_paragraph()
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        run = p.add_run("\n（电子签章占位 —— 已审批通过）")
        run.font.size = Pt(14)
        run.font.color.rgb = RGBColor(0x00, 0x80, 0x00)
        _set_cn_font(run, "黑体")

    doc.save(path)
    return path
