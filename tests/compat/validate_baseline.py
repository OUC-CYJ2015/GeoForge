"""基线清单结构自检：用例、指标模板、采集状态必须一致。

不要求已采集；未采集时只报告进度，退出码 0。采集完成但指标缺失会报错。
"""

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
BASELINE = ROOT / "fixtures" / "baseline"
MANIFEST = BASELINE / "manifest.json"
INDEX = BASELINE / "metrics" / "index.json"
METRICS_DIR = BASELINE / "metrics"


def load(path):
    return json.loads(Path(path).read_text(encoding="utf-8"))


def main():
    failures = []
    manifest = load(MANIFEST)
    index = load(INDEX)

    case_ids = [case["id"] for case in manifest.get("cases", [])]
    indexed_ids = list(index.get("cases", {}))
    if len(set(case_ids)) != len(case_ids):
        failures.append("manifest.json: 用例 id 重复")
    if set(case_ids) != set(indexed_ids):
        failures.append("manifest 与 metrics/index.json 的用例集合不一致：%s vs %s"
                        % (sorted(case_ids), sorted(indexed_ids)))

    for case in manifest.get("cases", []):
        case_id = case["id"]
        entry = index["cases"].get(case_id)
        if entry is None:
            continue
        template = entry.get("template", {})
        if set(template) != {"artifact", "metrics"}:
            failures.append("%s: 模板必须只含 artifact 与 metrics" % case_id)
        if set(template.get("artifact", {})) != {"bytes", "sha256"}:
            failures.append("%s: artifact 模板字段应为 bytes/sha256" % case_id)
        if not template.get("metrics"):
            failures.append("%s: metrics 模板为空" % case_id)
        if not entry.get("primaryExtensions"):
            failures.append("%s: 缺少 primaryExtensions" % case_id)
        if "tolerance" not in entry:
            failures.append("%s: 缺少 tolerance" % case_id)

        captured = case.get("captured")
        metrics_path = METRICS_DIR / (case_id + ".json")
        if captured is None:
            continue
        if not metrics_path.is_file():
            failures.append("%s: 已采集但缺少指标文件 metrics/%s.json" % (case_id, case_id))
            continue
        metrics = load(metrics_path)
        artifact = metrics.get("artifact", {})
        if artifact.get("bytes") is None or not artifact.get("sha256"):
            failures.append("%s: 指标文件未回填 artifact.bytes/sha256" % case_id)
        if set(metrics.get("metrics", {})) != set(template.get("metrics", {})):
            failures.append("%s: 指标文件字段与模板不一致" % case_id)

    pending = [case["id"] for case in manifest.get("cases", []) if case.get("captured") is None]
    if failures:
        for item in failures:
            print("FAIL " + item)
        print("基线自检失败：%d 项" % len(failures))
        return 1

    total = len(case_ids)
    print("基线自检通过：%d/%d 已采集" % (total - len(pending), total))
    if pending:
        print("待采集：" + "、".join(pending))
    return 0


if __name__ == "__main__":
    sys.exit(main())
