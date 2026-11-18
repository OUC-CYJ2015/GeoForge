"""PDF 报告生成器 —— Playwright 渲染 HTML 模板

注意：Playwright 需要先安装浏览器（playwright install chromium）。
如果未安装，fallback 到直接提示需要安装，并优先返回 Word。

首期可关闭（ENABLE_PDF_EXPORT=0），只提供 Word 导出。
"""

from __future__ import annotations
import os
import time
from app.models import SafetyReport


_TEMPLATE_HTML = """<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<title>公路安全性评价报告</title>
<style>
  @page {{ size: A4; margin: 2cm 2.5cm; }}
  body {{ font-family: "Microsoft YaHei", "PingFang SC", sans-serif; color: #2C3E50; line-height: 1.7; }}
  h1 {{ font-size: 22px; color: #1A5FA3; border-bottom: 2px solid #1A5FA3; padding-bottom: 8px; margin-top: 28px; }}
  h2 {{ font-size: 17px; color: #2980B9; margin-top: 20px; }}
  h3 {{ font-size: 14px; color: #34495E; margin-top: 14px; }}
  .cover {{ text-align: center; padding-top: 120px; page-break-after: always; }}
  .cover h1 {{ font-size: 42px; border: none; color: #1A5FA3; }}
  .cover .meta {{ margin-top: 40px; font-size: 14px; color: #7F8C8D; }}
  .badge {{ display: inline-block; padding: 2px 10px; border-radius: 4px; font-size: 12px; }}
  .badge.pass {{ background: #27AE60; color: white; }}
  .badge.fail {{ background: #C0392B; color: white; }}
  .badge.warn {{ background: #F39C12; color: white; }}
  table {{ border-collapse: collapse; width: 100%; margin: 12px 0; }}
  th, td {{ border: 1px solid #BDC3C7; padding: 6px 10px; font-size: 13px; }}
  th {{ background: #ECF0F1; }}
  .watermark {{ text-align: center; color: #FF8000; font-size: 20px; font-weight: bold; margin-top: 60px; }}
  .watermark.approved {{ color: #27AE60; }}
</style>
</head>
<body>
{body}
</body>
</html>"""


def _render_html(report: SafetyReport) -> str:
    """把 SafetyReport 渲染成完整 HTML（Playwright 用它转 PDF）"""
    from datetime import datetime

    def level_color(level: str) -> str:
        return {"excellent": "#27AE60", "good": "#2ECC71", "average": "#F1C40F",
                "poor": "#E67E22", "critical": "#C0392B"}.get(level, "#7F8C8D")

    # 封面
    cover = f"""
    <div class="cover">
      <h1>公路安全性评价报告</h1>
      <div class="meta">
        <p>项目: <strong>{report.name}</strong></p>
        <p>公路等级: {report.road_grade} · 得分: {report.totalScore} · 等级: {report.level}</p>
        <p>编号: GF-SR-{report.id} · 日期: {datetime.fromtimestamp(report.generated_at/1000).strftime('%Y-%m-%d')}</p>
      </div>
    </div>
    """

    # 正文
    sections_html = ""
    for section in report.sections:
        body_md = section.body
        # 简单 Markdown → HTML
        body_html = body_md.replace("\n", "<br>").replace("## ", "<h2>").replace("</h2>", "</h2><br>")
        sections_html += f'<h1>{section.section_no}. {section.title}</h1><p>{body_html}</p>'

    # 风险点表
    hazard_rows = "".join(
        f"<tr><td>{hz.title}</td><td>{hz.category}</td><td>{hz.severity}</td>"
        f"<td>{hz.description}</td><td>{hz.suggestion or '-'}</td></tr>"
        for hz in report.hazards
    )
    hazard_table = f"""
    <h1>风险点汇总</h1>
    <table>
      <tr><th>标题</th><th>类别</th><th>级别</th><th>描述</th><th>建议</th></tr>
      {hazard_rows}
    </table>
    """ if report.hazards else ""

    # 水印
    if report.status == "draft":
        wm = '<div class="watermark">（未审批 · 仅供内部参考）</div>'
    elif report.status == "approved":
        wm = '<div class="watermark approved">（电子签章占位 —— 已审批通过）</div>'
    else:
        wm = ""

    return _TEMPLATE_HTML.format(body=cover + sections_html + hazard_table + wm)


def build(safety_report: SafetyReport, output_dir: str = "./exports") -> tuple[str | None, str]:
    """生成 PDF 返回 (path, note)。Playwright 未安装时返回 (None, fallback 说明)。"""
    os.makedirs(output_dir, exist_ok=True)

    try:
        from playwright.sync_api import sync_playwright
    except ImportError:
        return None, "Playwright 未安装，PDF 导出不可用。请先 `pip install playwright && playwright install chromium`"

    html = _render_html(safety_report)
    filename = f"{safety_report.id}_report.pdf"
    path = os.path.abspath(os.path.join(output_dir, filename))

    try:
        with sync_playwright() as p:
            browser = p.chromium.launch()
            page = browser.new_page()
            page.set_content(html)
            page.pdf(path=path, format="A4", print_background=True)
            browser.close()
        return path, "PDF 生成成功"
    except Exception as exc:
        return None, f"Playwright 渲染失败: {exc}"
