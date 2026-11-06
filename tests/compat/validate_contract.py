"""Phase 0 契约自检：样例校验 + 错误码一致性。

只依赖 Python 标准库，不需要安装 jsonschema。由 CTest 注册运行：
    python tests/compat/validate_contract.py
退出码 0 表示全部通过，1 表示存在契约偏差。
"""

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SCHEMA_DIR = ROOT / "docs"
JOBS_DIR = ROOT / "fixtures" / "jobs"
RESULTS_DIR = ROOT / "fixtures" / "results"
EVENTS_DIR = ROOT / "fixtures" / "events"
HEADER = ROOT / "sdk" / "include" / "geoforge" / "error_codes.h"
DOC = SCHEMA_DIR / "job-schema.md"


def load_json(path):
    return json.loads(Path(path).read_text(encoding="utf-8"))


def type_ok(value, expected):
    if expected == "object":
        return isinstance(value, dict)
    if expected == "array":
        return isinstance(value, list)
    if expected == "string":
        return isinstance(value, str)
    if expected == "boolean":
        return isinstance(value, bool)
    if expected == "integer":
        return isinstance(value, int) and not isinstance(value, bool)
    if expected == "number":
        return isinstance(value, (int, float)) and not isinstance(value, bool)
    return True


def validate(value, schema, path, errors):
    """实现契约用到的 JSON Schema 子集：type/required/properties/enum/const/if-then。"""
    if "type" in schema and not type_ok(value, schema["type"]):
        errors.append("%s: 期望 %s，实际 %s" % (path, schema["type"], type(value).__name__))
        return
    if "const" in schema and value != schema["const"]:
        errors.append("%s: 期望常量 %r" % (path, schema["const"]))
    if "enum" in schema and value not in schema["enum"]:
        errors.append("%s: 取值 %r 不在枚举内" % (path, value))

    if isinstance(value, dict):
        props = schema.get("properties", {})
        for key in schema.get("required", []):
            if key not in value:
                errors.append("%s: 缺少必填字段 %s" % (path, key))
        if schema.get("additionalProperties") is False:
            for key in sorted(set(value) - set(props)):
                errors.append("%s: 出现未知字段 %s" % (path, key))
        for key, sub in props.items():
            if key in value:
                validate(value[key], sub, "%s.%s" % (path, key), errors)

    if isinstance(value, list):
        if "minItems" in schema and len(value) < schema["minItems"]:
            errors.append("%s: 元素数 %d 少于 %d" % (path, len(value), schema["minItems"]))
        if "maxItems" in schema and len(value) > schema["maxItems"]:
            errors.append("%s: 元素数 %d 多于 %d" % (path, len(value), schema["maxItems"]))
        if "items" in schema:
            for index, item in enumerate(value):
                validate(item, schema["items"], "%s[%d]" % (path, index), errors)

    if isinstance(value, str) and "minLength" in schema and len(value) < schema["minLength"]:
        errors.append("%s: 长度不足 %d" % (path, schema["minLength"]))
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        if "minimum" in schema and value < schema["minimum"]:
            errors.append("%s: %r 小于下限 %r" % (path, value, schema["minimum"]))
        if "maximum" in schema and value > schema["maximum"]:
            errors.append("%s: %r 大于上限 %r" % (path, value, schema["maximum"]))

    for branch in schema.get("allOf", []):
        condition = branch.get("if")
        if condition is None:
            continue
        probe = []
        validate(value, condition, path, probe)
        if not probe and "then" in branch:
            validate(value, branch["then"], path, errors)


def expect(failures, label, data, schema, should_pass):
    errors = []
    validate(data, schema, "$", errors)
    if should_pass and errors:
        failures.append("%s: 应通过但失败 -> %s" % (label, "; ".join(errors)))
    if not should_pass and not errors:
        failures.append("%s: 应失败但通过" % label)


def enum_name_to_code(name):
    if name == "GEOFORGE_OK":
        return "Ok"
    suffix = name[len("GEOFORGE_E_"):]
    return "".join(part.capitalize() for part in suffix.split("_"))


def check_versions(failures, job_schema, job_files):
    version_schema = job_schema["properties"]["version"]
    if version_schema.get("const") != 1:
        failures.append("job.schema.json: version 的 const 应为 1")

    doc_head = DOC.read_text(encoding="utf-8").splitlines()[0]
    if "v1" not in doc_head:
        failures.append("job-schema.md: 标题应与 schema 的 version=1 对应")

    for path in job_files:
        data = load_json(path)
        if data.get("version") != 1:
            failures.append("%s: 样例必须显式携带 version: 1" % path.name)


def check_error_codes(failures):
    text = HEADER.read_text(encoding="utf-8")
    pairs = re.findall(r"(GEOFORGE(?:_E)?_[A-Z0-9_]+)\s*=\s*(\d+)", text)
    codes = {name: int(value) for name, value in pairs}
    strings = {name: enum_name_to_code(name) for name in codes}
    error_code_count = len(codes)

    if len(set(codes.values())) != len(codes):
        failures.append("error_codes.h: 存在重复的错误码数值")

    doc = DOC.read_text(encoding="utf-8")
    rows = set(re.findall(r"\|\s*`([A-Za-z]+)`\s*\|\s*`(GEOFORGE_[A-Z_]+)`\s*\|", doc))
    expected = {(strings[name], name) for name in codes}
    if rows != expected:
        missing = expected - rows
        extra = rows - expected
        failures.append("job-schema.md §6 与 error_codes.h 不一致：缺少 %s，多余 %s"
                        % (sorted(missing), sorted(extra)))

    result_schema = load_json(SCHEMA_DIR / "result.schema.json")
    values = set(result_schema["properties"]["code"]["enum"])
    if values != set(strings.values()):
        failures.append("result.schema.json 的 code 枚举与 error_codes.h 不一致")

    return error_code_count


def check_events(failures, schema):
    for path in sorted(EVENTS_DIR.glob("*.jsonl")):
        for number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
            if not line.strip():
                continue
            expect(failures, "%s:%d" % (path.name, number), json.loads(line), schema, True)
    for path in sorted((EVENTS_DIR / "invalid").glob("*.jsonl")):
        errors = 0
        for line in path.read_text(encoding="utf-8").splitlines():
            if not line.strip():
                continue
            probe = []
            validate(json.loads(line), schema, "$", probe)
            errors += len(probe)
        if errors == 0:
            failures.append("%s: 应失败但通过" % path.name)


def main():
    failures = []
    job_schema = load_json(SCHEMA_DIR / "job.schema.json")
    result_schema = load_json(SCHEMA_DIR / "result.schema.json")
    event_schema = load_json(SCHEMA_DIR / "event.schema.json")

    positive_jobs = sorted(JOBS_DIR.glob("*.json"))
    if len(positive_jobs) != 6:
        failures.append("fixtures/jobs: 期望 6 个作业类型样例，实际 %d 个" % len(positive_jobs))
    for path in positive_jobs:
        expect(failures, path.name, load_json(path), job_schema, True)
    for path in sorted((JOBS_DIR / "invalid").glob("*.json")):
        expect(failures, "invalid/" + path.name, load_json(path), job_schema, False)

    for path in sorted(RESULTS_DIR.glob("*.json")):
        expect(failures, "results/" + path.name, load_json(path), result_schema, True)
    for path in sorted((RESULTS_DIR / "invalid").glob("*.json")):
        expect(failures, "results/invalid/" + path.name, load_json(path), result_schema, False)

    check_events(failures, event_schema)
    error_code_count = check_error_codes(failures)
    check_versions(failures, job_schema, positive_jobs)

    if failures:
        for item in failures:
            print("FAIL " + item)
        print("契约自检失败：%d 项" % len(failures))
        return 1
    print("契约自检通过：作业样例 %d 个、返回 %d 个、事件序列 %d 组、错误码 %d 个"
          % (len(positive_jobs), len(list(RESULTS_DIR.glob("*.json"))),
             len(list(EVENTS_DIR.glob("*.jsonl"))), error_code_count))
    return 0


if __name__ == "__main__":
    sys.exit(main())
