"""PDF 报告生成器 —— Playwright 渲染 HTML

版式与 Word 版一致：A4、正文宋体小四、固定行距、章标题黑体三号居中、
页眉（项目名 + 安全性评价报告）、页脚（编制单位 + 第 N 页）、表题与全框线表格。

说明：PDF 页码为连续阿拉伯数字；Word 版目录/正文页码格式（罗马数字 + 正文重排）
      由 docx 分节实现。若未安装 Playwright 浏览器，返回 (None, 提示)。
"""

from __future__ import annotations

import html
import os

from app.models import SafetyReport

CN_NUM = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九", "十", "十一", "十二"]

_CSS = """
@page { size: A4; }
* { box-sizing: border-box; }
body {
  margin: 0; color: #000;
  font-family: "SimSun", "宋体", "Songti SC", serif;
  font-size: 12pt; line-height: 23pt;
}
p { margin: 0; text-indent: 2em; text-align: justify; }
h1.chapter {
  font-family: "SimHei", "黑体", "Heiti SC", sans-serif;
  font-size: 15pt; font-weight: normal; text-align: center;
  margin: 0 0 14pt; page-break-before: always;
}
h1.chapter.first { page-break-before: avoid; }
h2 {
  font-family: "SimHei", "黑体", "Heiti SC", sans-serif;
  font-size: 14pt; font-weight: bold;
  margin: 12pt 0 6pt; page-break-after: avoid;
}
h3 {
  font-family: "SimHei", "黑体", "Heiti SC", sans-serif;
  font-size: 12pt; font-weight: bold;
  margin: 8pt 0 4pt; page-break-after: avoid;
}
.caption {
  text-align: center; font-size: 10.5pt; font-weight: bold;
  margin: 6pt 0 3pt; page-break-after: avoid;
}
table { width: 100%; border-collapse: collapse; font-size: 10.5pt; margin: 0 0 12pt; }
th, td { border: 0.5pt solid #000; padding: 2pt 4pt; text-align: center; vertical-align: middle; }
th { font-weight: bold; }
td.long { text-align: left; }
.cover { text-align: center; page-break-after: always; padding-top: 150pt; }
.cover .proj { font-family: "SimHei","黑体",sans-serif; font-size: 22pt; font-weight: bold; margin-bottom: 18pt; }
.cover .phase { font-family: "SimHei","黑体",sans-serif; font-size: 18pt; font-weight: bold; }
.cover .title { font-family: "SimHei","黑体",sans-serif; font-size: 36pt; font-weight: bold; margin: 10pt 0 120pt; }
.cover .org { font-family: "SimHei","黑体",sans-serif; font-size: 16pt; margin-bottom: 10pt; }
.cover .date { font-size: 14pt; }
.cover .no { font-size: 10.5pt; margin-top: 8pt; }
.toc-title {
  font-family: "SimHei","黑体",sans-serif; font-size: 16pt; font-weight: bold;
  text-align: center; margin: 0 0 18pt;
}
.toc { page-break-after: always; }
.toc-row { display: flex; align-items: baseline; white-space: nowrap; font-size: 12pt; line-height: 22pt; }
.toc-row.lv2 { padding-left: 2em; }
.toc-row.lv3 { padding-left: 4em; }
.toc-row .t { flex: 0 0 auto; }
.toc-row .dots { flex: 1 1 auto; min-width: 1em; border-bottom: 1px dotted #000; margin: 0 4pt 3pt; }
.toc-row .pg { flex: 0 0 2.5em; text-align: right; }
"""


def _esc(text: str) -> str:
    return html.escape(str(text or ""))


def _section_heading(sec, is_first_chapter: bool) -> str:
    key = sec.section_no or sec.title
    if sec.level == 1:
        if sec.section_no:
            ch = int(sec.section_no.split(".")[0])
            title = f"第{CN_NUM[ch] if ch < len(CN_NUM) else ch}章  {sec.title}"
        else:
            title = sec.title
        cls = "chapter first" if is_first_chapter else "chapter"
        return f'<h1 class="{cls}" data-toc="{_esc(key)}">{_esc(title)}</h1>'
    if sec.level == 2:
        return f'<h2 data-toc="{_esc(key)}">{_esc(sec.section_no)}  {_esc(sec.title)}</h2>'
    return f'<h3 data-toc="{_esc(key)}">{_esc(sec.section_no)}  {_esc(sec.title)}</h3>'


def _table_html(tbl) -> str:
    parts = []
    if tbl.caption:
        parts.append(f'<div class="caption">{_esc(tbl.caption)}</div>')
    parts.append("<table>")
    if tbl.widths_cm:
        total = sum(tbl.widths_cm) or 1
        parts.append("<colgroup>")
        for w in tbl.widths_cm:
            parts.append(f'<col style="width:{w / total * 100:.1f}%">')
        parts.append("</colgroup>")
    parts.append("<thead><tr>")
    for h in tbl.headers:
        parts.append(f"<th>{_esc(h)}</th>")
    parts.append("</tr></thead><tbody>")
    for row in tbl.rows:
        parts.append("<tr>")
        for i, cell in enumerate(row):
            cls = ' class="long"' if len(str(cell)) > 14 else ""
            parts.append(f"<td{cls}>{_esc(cell)}</td>")
        parts.append("</tr>")
    parts.append("</tbody></table>")
    return "".join(parts)


def _render_html(report: SafetyReport, toc_pages: dict[str, str] | None = None, with_cover: bool = True) -> str:
    project = report.project_name or report.name or "公路工程项目"
    compiler = report.compiler or "GeoForge 安全评价中心"
    date_str = __import__("time").strftime(
        "%Y年%m月", __import__("time").localtime((report.generated_at or 0) / 1000)
    )

    cover = (
        '<div class="cover">'
        f'<div class="proj">{_esc(project)}</div>'
        f'<div class="phase">{_esc(report.phase or "初步设计阶段")}</div>'
        '<div class="title">安全性评价报告</div>'
        f'<div class="org">{_esc(compiler)}</div>'
        f'<div class="date">{_esc(date_str)}</div>'
        f'<div class="no">报告编号：{_esc(report.id)}</div>'
        "</div>"
    )

    # 目录
    toc_rows = []
    for sec in report.sections:
        if sec.level == 1 and sec.section_no:
            ch = int(sec.section_no.split(".")[0])
            label = f"第{CN_NUM[ch] if ch < len(CN_NUM) else ch}章  {sec.title}"
        elif sec.level == 1:
            label = sec.title
        else:
            label = f"{sec.section_no}  {sec.title}"
        key = sec.section_no or sec.title
        page = (toc_pages or {}).get(key, "")
        toc_rows.append(
            f'<div class="toc-row lv{sec.level}"><span class="t">{_esc(label)}</span>'
            f'<span class="dots"></span><span class="pg">{_esc(page)}</span></div>'
        )
    toc = '<div class="toc"><div class="toc-title">目    录</div>' + "".join(toc_rows) + "</div>"

    # 正文
    body = []
    first_chapter = True
    for sec in report.sections:
        body.append(_section_heading(sec, first_chapter and sec.level == 1))
        if sec.level == 1:
            first_chapter = False
        for line in (sec.body or "").split("\n"):
            line = line.strip()
            if line:
                body.append(f"<p>{_esc(line)}</p>")
        for tbl in sec.tables:
            body.append(_table_html(tbl))

    return (
        "<!DOCTYPE html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\">"
        f"<style>{_CSS}</style></head><body>"
        f"{cover if with_cover else ''}{toc}{''.join(body)}</body></html>"
    )


_HEADER_TMPL = """
<div style="width:100%;padding:0 3.2cm;font-family:'SimSun','宋体',serif;font-size:9pt;
            display:flex;justify-content:space-between;border-bottom:0.5pt solid #000;padding-bottom:2pt;">
  <span>__PROJECT__</span><span>安全性评价报告</span>
</div>
"""

_FOOTER_TMPL = """
<div style="width:100%;padding:0 3.2cm;font-family:'SimSun','宋体',serif;font-size:10.5pt;
            display:flex;justify-content:space-between;">
  <span>__COMPILER__</span><span>第<span class="pageNumber"></span>页</span>
</div>
"""


def build(report: SafetyReport, output_dir: str = "./exports") -> tuple[str | None, str]:
    os.makedirs(output_dir, exist_ok=True)
    try:
        from playwright.sync_api import sync_playwright
    except ImportError:
        return None, "未安装 Playwright，PDF 导出不可用（可先导出 Word）"

    path = os.path.abspath(os.path.join(output_dir, f"{report.id}_report.pdf"))
    project = report.project_name or report.name or "公路工程项目"
    compiler = report.compiler or "GeoForge 安全评价中心"

    header = _HEADER_TMPL.replace("__PROJECT__", _esc(project))
    footer = _FOOTER_TMPL.replace("__COMPILER__", _esc(compiler))

    try:
        with sync_playwright() as p:
            browser = None
            last_err = None
            # 优先后台 Chromium；未安装时回退到系统 Edge / Chrome
            for kwargs in ({}, {"channel": "msedge"}, {"channel": "chrome"}):
                try:
                    browser = p.chromium.launch(**kwargs)
                    break
                except Exception as exc:
                    last_err = exc
            if browser is None:
                raise RuntimeError(str(last_err))

            page = browser.new_page(viewport={"width": 552, "height": 933})

            def measure(toc_map):
                page.set_content(_render_html(report, toc_map, with_cover=False), wait_until="load")
                return page.evaluate(
                    """() => {
                        const pageH = 933;           // A4 内容区高度（px @96dpi，上下边距各 2.5cm）
                        const out = {};
                        const off = el => el.getBoundingClientRect().top + window.scrollY;
                        const toc = document.querySelector('.toc');
                        const tocPages = toc ? Math.max(1, Math.ceil(toc.offsetHeight / pageH)) : 0;
                        const heads = Array.from(document.querySelectorAll('[data-toc]'));
                        const chapters = heads.filter(h => h.tagName === 'H1');
                        let cursor = tocPages + 1;   // 第一章所在页（目录之后）
                        chapters.forEach((ch, i) => {
                            const start = off(ch);
                            const end = i + 1 < chapters.length ? off(chapters[i + 1]) : document.body.scrollHeight;
                            heads.filter(h => off(h) >= start && off(h) < end).forEach(h => {
                                out[h.dataset.toc] = String(cursor + Math.floor((off(h) - start) / pageH));
                            });
                            cursor += Math.max(1, Math.ceil((end - start) / pageH));
                        });
                        return out;
                    }"""
                )

            # 两遍测量：第二遍消除“目录自身页数因页码占位变化”带来的偏移
            toc_pages = measure(None)
            toc_pages = measure(toc_pages)

            # 封面：不显示页眉页脚
            cover_path = os.path.abspath(os.path.join(output_dir, f"{report.id}_cover.pdf"))
            page.set_content(_render_html(report, toc_pages, with_cover=True), wait_until="load")
            page.evaluate(
                "document.querySelectorAll('.toc, body > *:not(.cover)').forEach(n => n.remove());"
                "const c = document.querySelector('.cover'); if (c) c.style.pageBreakAfter = 'auto';"
            )
            page.pdf(
                path=cover_path,
                format="A4",
                print_background=True,
                margin={"top": "2.5cm", "bottom": "2.5cm", "left": "3.2cm", "right": "3.2cm"},
            )

            # 目录 + 正文：显示页眉页脚
            body_path = os.path.abspath(os.path.join(output_dir, f"{report.id}_body.pdf"))
            page.set_content(_render_html(report, toc_pages, with_cover=False), wait_until="load")
            page.pdf(
                path=body_path,
                format="A4",
                print_background=True,
                display_header_footer=True,
                header_template=header,
                footer_template=footer,
                margin={"top": "2.5cm", "bottom": "2.5cm", "left": "3.2cm", "right": "3.2cm"},
            )
            browser.close()

        # 合并封面与正文
        from pypdf import PdfWriter, PdfReader
        writer = PdfWriter()
        for part in (cover_path, body_path):
            for pg in PdfReader(part).pages:
                writer.add_page(pg)
        with open(path, "wb") as fh:
            writer.write(fh)
        for part in (cover_path, body_path):
            try:
                os.remove(part)
            except OSError:
                pass

        return path, "PDF 生成成功"
    except Exception as exc:  # Playwright 浏览器未安装等
        return None, f"PDF 生成失败：{exc}（可执行 playwright install chromium 后重试）"
