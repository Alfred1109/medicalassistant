"""Quality report documents sharing the prepared metrics and provenance."""
import csv
import io
from html import escape

from app.core.csv_export import csv_safe


def report_rows(row):
    lines = []

    def add(section, key, value, context=""):
        lines.append((section, key, value, context))

    add("report", "title", row["rule"]["title"], "签认口径及人工复算质控报告")
    add("report", "id", str(row["_id"]))
    add("report", "generated_at", row["generated_at"], "UTC")
    add("rule", "id", row["rule"]["id"], row["rule"]["evidence_reference"])
    if icf := row["rule"]["icf"]:
        add("rule", "ICF 类目", " / ".join(icf["codes"]), "按患者和类目抽取首末次已审核评估")
        add("rule", "达标限定值", icf["attainment_qualifier"], "末次可比较限定值不超过此阈值")
        add("rule", "改善点数", icf["improvement_points"], "首次限定值减末次限定值")
    if row["rule"]["followup"]:
        add("rule", "随访范围", "计划时间及报告截取时状态", "作废、软删除及无法识别状态不进分母")
    selected_centers = row["scope"]["center_ids"]
    for entry in row["rule"]["signatures"]:
        if entry["center_id"] in selected_centers:
            add("rule", "签认", entry["center_id"], f'{entry["signed_by"]} / {entry["signed_at"]} / {entry["note"]}')
    add("scope", "patient_count", row["patient_count"])
    for field, value in row["scope"].items():
        add("scope", field, value, "UTC，左闭右开" if field in {"start", "end"} else "")
    for source, quality in row.get("date_quality", {}).items():
        add(source, "缺失日期", quality["missing"], "当前授权患者范围全量，不能归入报告时间窗")
        add(source, "无效日期", quality["invalid"], "当前授权患者范围全量，不能归入报告时间窗")
    for item in row["metrics"]:
        add("metric", item["label"], item["value"], f'{item["numerator"]}/{item["denominator"]} '
            f'缺失={item["missing"]} {item["comparison"]}={item["threshold"]} {item["state"]}')
    for center in row["centers"]:
        add("center", "患者人数", center["patient_count"], center["center_id"])
        for item in center["metrics"]:
            add("center", item["label"], item["value"], f'中心 {center["center_id"]} '
                f'{item["numerator"]}/{item["denominator"]} 缺失={item["missing"]} {item["state"]}')
    for entry in row["comparison_history"]:
        add("manual_comparison", "一致" if entry["matched"] else "差异", entry["actor_id"],
            f'{entry["at"]} / {entry["reference"]}')
        for result in entry["counts"]:
            add("manual_comparison", result["metric"], result["numerator"], result["denominator"])
    if dispatch := row.get("alert_dispatch"):
        add("clinical_alert", "已记录预警", len(dispatch["triggered"]),
            f'{dispatch["actor_id"]} / {dispatch["at"]} / {dispatch["note"]}')
        for alert in dispatch["triggered"]:
            add("clinical_alert", alert["metric_key"], alert["alert_id"])
    for source, records in row["audit"].items():
        for record in records:
            result = record.get("qualifiers", record.get("status"))
            add(source, "来源记录", record["id"], f'{record["date"]} / 版本 {record["version"]} / {result}')
    return lines


def export_csv(row):
    stream = io.StringIO(newline="")
    writer = csv.writer(stream)
    writer.writerow(("section", "metric", "value", "context"))
    writer.writerows([csv_safe(cell) for cell in line] for line in report_rows(row))
    return ("\ufeff" + stream.getvalue()).encode("utf-8")


def export_html(row):
    title = escape(row["rule"]["title"])
    rendered = []
    for line in report_rows(row):
        rendered.append("<tr>" + "".join(f"<td>{escape(str(cell)) if cell is not None else '—'}</td>" for cell in line) + "</tr>")
    return ("""<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>正式临床质控报告</title>
<style>
body{margin:2rem auto;padding:0 1rem;max-width:64rem;font:15px/1.55 sans-serif;color:#182324}
table{width:100%;border-collapse:collapse}th,td{border:1px solid #8a9a9c;text-align:left;padding:.5rem;overflow-wrap:anywhere}
thead{background:#eef8f7}button{margin-bottom:1rem;padding:.55rem .85rem}tr{break-inside:avoid}
@media print{body{margin:0;padding:0}button{display:none}thead{display:table-header-group}}
</style>
""" + f"<h1>{title}</h1>" + """
<p>正式临床质控报告 · 已完成签认及人工复算</p>
<button type="button" onclick="window.print()">打印或另存 PDF</button>
<table><thead><tr><th>类别</th><th>项目</th><th>结果</th><th>来源与口径</th></tr></thead><tbody>
""" + "".join(rendered) + "</tbody></table></html>")
