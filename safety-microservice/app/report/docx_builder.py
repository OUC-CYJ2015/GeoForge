"""Word 报告生成器 —— python-docx

版式对齐公路工程行业《安全性评价报告》惯例（参照真实案例）：
- A4，左右边距 3.2cm，上下 2.5cm
- 正文：宋体 + Times New Roman 小四（12pt），首行缩进 2 字符，固定行距 23pt
- 章标题：黑体三号（15pt）居中；节标题：黑体 14pt 加粗；小节标题：黑体 12pt 加粗
- 页眉：项目名称 + “安全性评价报告”，页脚：编制单位 + 第 N 页
- 目录：Word 域，打开后可更新；目录页码用罗马数字，正文从 1 开始
- 表格：三线/全框线，表题居中加粗，表内五号字
"""

from __future__ import annotations

import os
import time

from docx import Document
from docx.enum.section import WD_SECTION
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_LINE_SPACING, WD_TAB_ALIGNMENT
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Pt, RGBColor

from app.models import SafetyReport

CN_NUM = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九", "十", "十一", "十二"]


# —— 底层工具 ——

def _set_font(run, cn="宋体", size=12, bold=False):
    run.font.name = "Times New Roman"
    run.font.size = Pt(size)
    run.font.bold = bold
    run.font.color.rgb = RGBColor(0, 0, 0)
    rpr = run._element.get_or_add_rPr()
    rfonts = rpr.find(qn("w:rFonts"))
    if rfonts is None:
        rfonts = OxmlElement("w:rFonts")
        rpr.insert(0, rfonts)
    rfonts.set(qn("w:ascii"), "Times New Roman")
    rfonts.set(qn("w:hAnsi"), "Times New Roman")
    rfonts.set(qn("w:eastAsia"), cn)


def _set_style_font(style, cn="宋体", size=12, bold=False):
    style.font.name = "Times New Roman"
    style.font.size = Pt(size)
    style.font.bold = bold
    style.font.color.rgb = RGBColor(0, 0, 0)
    rpr = style.element.get_or_add_rPr()
    rfonts = rpr.find(qn("w:rFonts"))
    if rfonts is None:
        rfonts = OxmlElement("w:rFonts")
        rpr.insert(0, rfonts)
    rfonts.set(qn("w:ascii"), "Times New Roman")
    rfonts.set(qn("w:hAnsi"), "Times New Roman")
    rfonts.set(qn("w:eastAsia"), cn)


def _para_bottom_border(paragraph):
    ppr = paragraph._p.get_or_add_pPr()
    pbdr = OxmlElement("w:pBdr")
    bottom = OxmlElement("w:bottom")
    bottom.set(qn("w:val"), "single")
    bottom.set(qn("w:sz"), "6")
    bottom.set(qn("w:space"), "1")
    bottom.set(qn("w:color"), "000000")
    pbdr.append(bottom)
    ppr.append(pbdr)


def _add_field(paragraph, instr: str, placeholder: str = ""):
    run = paragraph.add_run()
    _set_font(run, size=10.5)
    fld_begin = OxmlElement("w:fldChar")
    fld_begin.set(qn("w:fldCharType"), "begin")
    instr_el = OxmlElement("w:instrText")
    instr_el.set(qn("xml:space"), "preserve")
    instr_el.text = instr
    fld_sep = OxmlElement("w:fldChar")
    fld_sep.set(qn("w:fldCharType"), "separate")
    text_el = OxmlElement("w:t")
    text_el.text = placeholder
    fld_end = OxmlElement("w:fldChar")
    fld_end.set(qn("w:fldCharType"), "end")
    run._r.append(fld_begin)
    run._r.append(instr_el)
    run._r.append(fld_sep)
    run._r.append(text_el)
    run._r.append(fld_end)


def _set_page_number_format(section, fmt: str, start: int = 1):
    sect_pr = section._sectPr
    pg = sect_pr.find(qn("w:pgNumType"))
    if pg is None:
        pg = OxmlElement("w:pgNumType")
        sect_pr.append(pg)
    pg.set(qn("w:fmt"), fmt)
    pg.set(qn("w:start"), str(start))


def _enable_update_fields(doc):
    settings = doc.settings.element
    uf = settings.find(qn("w:updateFields"))
    if uf is None:
        uf = OxmlElement("w:updateFields")
        settings.append(uf)
    uf.set(qn("w:val"), "true")


def _setup_section(section):
    section.page_width = Cm(21)
    section.page_height = Cm(29.7)
    section.top_margin = Cm(2.5)
    section.bottom_margin = Cm(2.5)
    section.left_margin = Cm(3.2)
    section.right_margin = Cm(3.2)
    section.header_distance = Cm(1.5)
    section.footer_distance = Cm(1.5)


def _build_header(section, project_name: str):
    section.header.is_linked_to_previous = False
    p = section.header.paragraphs[0]
    p.text = ""
    p.paragraph_format.first_line_indent = Pt(0)
    p.paragraph_format.space_after = Pt(0)
    p.paragraph_format.tab_stops.add_tab_stop(Cm(14.6), WD_TAB_ALIGNMENT.RIGHT)
    r1 = p.add_run(project_name)
    _set_font(r1, size=9)
    r2 = p.add_run("\t安全性评价报告")
    _set_font(r2, size=9)
    _para_bottom_border(p)


def _build_footer(section, compiler: str):
    section.footer.is_linked_to_previous = False
    p = section.footer.paragraphs[0]
    p.text = ""
    p.paragraph_format.first_line_indent = Pt(0)
    p.paragraph_format.tab_stops.add_tab_stop(Cm(14.6), WD_TAB_ALIGNMENT.RIGHT)
    r = p.add_run(compiler)
    _set_font(r, size=10.5)
    label = p.add_run("\t第")
    _set_font(label, size=10.5)
    _add_field(p, "PAGE")
    tail = p.add_run("页")
    _set_font(tail, size=10.5)


# —— 主流程 ——

def build(report: SafetyReport, output_dir: str = "./exports") -> str:
    os.makedirs(output_dir, exist_ok=True)
    path = os.path.abspath(os.path.join(output_dir, f"{report.id}_report.docx"))

    doc = Document()
    _enable_update_fields(doc)

    # 正文样式
    normal = doc.styles["Normal"]
    _set_style_font(normal, cn="宋体", size=12)
    normal.paragraph_format.line_spacing_rule = WD_LINE_SPACING.EXACTLY
    normal.paragraph_format.line_spacing = Pt(23)
    normal.paragraph_format.space_before = Pt(0)
    normal.paragraph_format.space_after = Pt(0)
    normal.paragraph_format.first_line_indent = Pt(24)

    # 标题样式（供目录域识别）
    for name, cn, size, align, before, after in [
        ("Heading 1", "黑体", 15, WD_ALIGN_PARAGRAPH.CENTER, 12, 12),
        ("Heading 2", "黑体", 14, WD_ALIGN_PARAGRAPH.LEFT, 12, 6),
        ("Heading 3", "黑体", 12, WD_ALIGN_PARAGRAPH.LEFT, 6, 3),
    ]:
        st = doc.styles[name]
        _set_style_font(st, cn=cn, size=size, bold=(size < 15))
        st.paragraph_format.alignment = align
        st.paragraph_format.space_before = Pt(before)
        st.paragraph_format.space_after = Pt(after)
        st.paragraph_format.first_line_indent = Pt(0)
        st.paragraph_format.line_spacing_rule = WD_LINE_SPACING.EXACTLY
        st.paragraph_format.line_spacing = Pt(size + 9)

    project = report.project_name or report.name or "公路工程项目"
    compiler = report.compiler or "GeoForge 安全评价中心"
    date_str = time.strftime("%Y年%m月", time.localtime((report.generated_at or time.time() * 1000) / 1000))

    # ============ 第 1 节：封面 ============
    cover_section = doc.sections[0]
    _setup_section(cover_section)
    cover_section.header.is_linked_to_previous = False
    cover_section.footer.is_linked_to_previous = False

    for _ in range(5):
        doc.add_paragraph()

    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p.paragraph_format.first_line_indent = Pt(0)
    r = p.add_run(project)
    _set_font(r, cn="黑体", size=22, bold=True)

    doc.add_paragraph()
    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p.paragraph_format.first_line_indent = Pt(0)
    r = p.add_run(f"{report.phase or '初步设计阶段'}")
    _set_font(r, cn="黑体", size=18, bold=True)

    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p.paragraph_format.first_line_indent = Pt(0)
    p.paragraph_format.space_before = Pt(6)
    r = p.add_run("安全性评价报告")
    _set_font(r, cn="黑体", size=36, bold=True)

    for _ in range(8):
        doc.add_paragraph()

    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p.paragraph_format.first_line_indent = Pt(0)
    r = p.add_run(compiler)
    _set_font(r, cn="黑体", size=16)

    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p.paragraph_format.first_line_indent = Pt(0)
    r = p.add_run(date_str)
    _set_font(r, size=14)

    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p.paragraph_format.first_line_indent = Pt(0)
    r = p.add_run(f"报告编号：{report.id}")
    _set_font(r, size=10.5)

    # ============ 第 2 节：目录 ============
    toc_section = doc.add_section(WD_SECTION.NEW_PAGE)
    _setup_section(toc_section)
    _build_header(toc_section, project)
    _build_footer(toc_section, compiler)
    _set_page_number_format(toc_section, "upperRoman", 1)

    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p.paragraph_format.first_line_indent = Pt(0)
    p.paragraph_format.space_after = Pt(18)
    r = p.add_run("目    录")
    _set_font(r, cn="黑体", size=16, bold=True)

    toc_p = doc.add_paragraph()
    toc_p.paragraph_format.first_line_indent = Pt(0)
    _add_field(toc_p, 'TOC \\o "1-3" \\h \\z \\u', "（打开文档后按 Ctrl+A 再按 F9 更新目录）")

    # ============ 第 3 节：正文 ============
    body_section = doc.add_section(WD_SECTION.NEW_PAGE)
    _setup_section(body_section)
    _build_header(body_section, project)
    _build_footer(body_section, compiler)
    _set_page_number_format(body_section, "decimal", 1)

    first_chapter = True
    for sec in report.sections:
        # 章标题
        if sec.level == 1:
            if sec.section_no:
                ch = int(sec.section_no.split(".")[0])
                title = f"第{CN_NUM[ch] if ch < len(CN_NUM) else ch}章  {sec.title}"
            else:
                title = sec.title
            h = doc.add_paragraph(style="Heading 1")
            if not first_chapter:
                h.paragraph_format.page_break_before = True
            first_chapter = False
            r = h.add_run(title)
            _set_font(r, cn="黑体", size=15)
        elif sec.level == 2:
            h = doc.add_paragraph(style="Heading 2")
            r = h.add_run(f"{sec.section_no}  {sec.title}")
            _set_font(r, cn="黑体", size=14, bold=True)
        else:
            h = doc.add_paragraph(style="Heading 3")
            r = h.add_run(f"{sec.section_no}  {sec.title}")
            _set_font(r, cn="黑体", size=12, bold=True)

        # 正文段落
        for line in (sec.body or "").split("\n"):
            line = line.strip()
            if not line:
                continue
            p = doc.add_paragraph()
            r = p.add_run(line)
            _set_font(r, size=12)

        # 表格
        for tbl in sec.tables:
            _add_table(doc, tbl)

    doc.save(path)
    return path


def _add_table(doc, tbl):
    """插入表题 + 表格（全框线、五号字、表头加粗、跨页重复表头）"""
    if tbl.caption:
        cap = doc.add_paragraph()
        cap.alignment = WD_ALIGN_PARAGRAPH.CENTER
        cap.paragraph_format.first_line_indent = Pt(0)
        cap.paragraph_format.space_before = Pt(6)
        cap.paragraph_format.space_after = Pt(3)
        cap.paragraph_format.keep_with_next = True
        r = cap.add_run(tbl.caption)
        _set_font(r, size=10.5, bold=True)

    n_cols = len(tbl.headers) or (len(tbl.rows[0]) if tbl.rows else 1)
    table = doc.add_table(rows=1, cols=n_cols)
    table.style = "Table Grid"
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    table.autofit = True

    hdr = table.rows[0]
    tr_pr = hdr._tr.get_or_add_trPr()
    tbl_header = OxmlElement("w:tblHeader")
    tbl_header.set(qn("w:val"), "true")
    tr_pr.append(tbl_header)

    for i, text in enumerate(tbl.headers[:n_cols]):
        cell = hdr.cells[i]
        cell.text = ""
        p = cell.paragraphs[0]
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        p.paragraph_format.first_line_indent = Pt(0)
        p.paragraph_format.line_spacing_rule = WD_LINE_SPACING.SINGLE
        r = p.add_run(str(text))
        _set_font(r, size=10.5, bold=True)

    for row in tbl.rows:
        cells = table.add_row().cells
        for i in range(n_cols):
            text = str(row[i]) if i < len(row) else ""
            cell = cells[i]
            p = cell.paragraphs[0]
            p.alignment = WD_ALIGN_PARAGRAPH.CENTER if i == 0 or len(text) < 12 else WD_ALIGN_PARAGRAPH.LEFT
            p.paragraph_format.first_line_indent = Pt(0)
            p.paragraph_format.line_spacing_rule = WD_LINE_SPACING.SINGLE
            r = p.add_run(text)
            _set_font(r, size=10.5)

    if tbl.widths_cm:
        for i, w in enumerate(tbl.widths_cm[:n_cols]):
            for row in table.rows:
                row.cells[i].width = Cm(w)

    spacer = doc.add_paragraph()
    spacer.paragraph_format.first_line_indent = Pt(0)
    spacer.paragraph_format.space_after = Pt(0)
