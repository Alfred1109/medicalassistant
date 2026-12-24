"""Render the immutable report projection for patient download."""
from datetime import datetime
from io import BytesIO
from xml.sax.saxutils import escape
from zoneinfo import ZoneInfo

from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.cidfonts import UnicodeCIDFont
from reportlab.platypus import CondPageBreak, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle


FONT = "STSong-Light"
pdfmetrics.registerFont(UnicodeCIDFont(FONT))
STYLES = {
    "title": ParagraphStyle("title", fontName=FONT, fontSize=25, leading=34, spaceAfter=12),
    "heading": ParagraphStyle("heading", fontName=FONT, fontSize=14, leading=22,
                              textColor=colors.HexColor("#245B52"), spaceBefore=14, spaceAfter=5),
    "body": ParagraphStyle("body", fontName=FONT, fontSize=11, leading=18, wordWrap="CJK",
                           textColor=colors.HexColor("#1F2933"), spaceAfter=4),
}


def _local_time(value):
    return datetime.fromisoformat(value).astimezone(ZoneInfo("Asia/Shanghai")).strftime("%Y-%m-%d %H:%M")


def render_report(report):
    snapshot = report["snapshot"]
    buffer = BytesIO()
    document = SimpleDocTemplate(buffer, pagesize=A4, leftMargin=50, rightMargin=50,
                                 topMargin=48, bottomMargin=51, title="患者康复报告")
    blocks = []

    def add(text, style="body"):
        # User-entered text is content, never paragraph markup.
        def valid(char):
            return char in "\r\n\t" or ord(char) >= 32
        plain = "".join(char for char in str(text) if valid(char))
        if style == "heading":
            blocks.append(CondPageBreak(65))
        blocks.append(Paragraph(escape(plain).replace("\n", "<br/>"), STYLES[style]))

    add("康复效果评估报告" if report.get("kind") == "outcome" else "患者康复报告", "title")
    add(f"{snapshot['patient_name']}　{snapshot['plan_name']}")
    add(f"报告周期　{report['start_date']} 至 {report['end_date']}（北京时间）")
    add(f"发布日期　{_local_time(report['published_at'])}")
    blocks.append(Spacer(1, 6))
    add("本期康复目标", "heading")
    add(snapshot["goal"] or "未记录康复目标")
    if "comparisons" in snapshot:
        add("本期前后对照", "heading")
        columns = [["评估项目", "初次", "末次", "变化", "对照时间（北京时间）"]]
        for item in snapshot["comparisons"]:
            columns.append([f"{item['title']} / {item['label']}", item["prior"], item["value"],
                            item["change"], f"{_local_time(item['from'])} 至 {_local_time(item['to'])}"])
        cells = [[Paragraph(escape(str(cell).replace("·", " / ")), STYLES["body"]) for cell in row] for row in columns]
        table = Table(cells, colWidths=[200, 50, 50, 50, A4[0] - 450], repeatRows=1, splitInRow=1)
        table.setStyle(TableStyle([
            ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#E1EFEA")),
            ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, colors.HexColor("#F5F8FA")]),
            ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
            ("LINEBELOW", (0, 0), (-1, -1), 0.4, colors.HexColor("#CFDCD8")),
        ]))
        blocks.extend([table, Spacer(1, 6)])
        add("方案初评与复评按记录时间对照；同期 ICF 属患者维度，视频角度范围不等于临床测量。数值变化不能证明训练因果。")

    def narrative():
        add("本期结论", "heading")
        add(report["conclusion"])
        add("下一步安排", "heading")
        add(report["next_steps"])

    if "comparisons" in snapshot:
        narrative()
        add("执行与随访依据", "heading")
        add(f"执行反馈 {snapshot['feedback_count']} 条，其中医护核验 {snapshot['verified_feedback_count']} 条；"
            f"本期内完整验收周期 {snapshot['accepted_cycle_count']} 个。"
            f"审阅通过随访 {snapshot['followup_count']} 次，已核验问卷 {snapshot['questionnaire_count']} 份。")
    else:
        add("随访与问卷", "heading")
        add(f"本期审阅通过的随访 {snapshot['followup_count']} 次。已核验且无待复核标记的问卷 {snapshot['questionnaire_count']} 份。")
    add("生命体征", "heading")
    if not snapshot["measurements"]:
        add("本期未取得可汇总的体征记录。")
    for row in snapshot["measurements"]:
        add(f"{row['label']}　{row['value']} {row['unit']}，{_local_time(row['at'])}（本期 {row['count']} 条）")
    if "comparisons" not in snapshot:
        add("康复执行", "heading")
        add(f"本期执行反馈 {snapshot['feedback_count']} 条，医护核验 {snapshot['verified_feedback_count']} 条。")
        add(f"完整落在本期内且已验收的训练周期 {snapshot['accepted_cycle_count']} 个。")
        narrative()

    def footer(canvas, doc):
        canvas.saveState()
        canvas.setFillColor(colors.HexColor("#526279"))
        canvas.setFont(FONT, 9)
        canvas.drawRightString(A4[0] - 50, 26, f"第 {doc.page} 页")
        canvas.restoreState()

    document.build(blocks, onFirstPage=footer, onLaterPages=footer)
    return buffer.getvalue()
