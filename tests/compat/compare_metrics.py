#!/usr/bin/env python3
"""按容差比较两份指标 JSON：基线（baseline）与候选（candidate）。

指标文件由各产物解析器生成（Phase 1/2 落地），格式示例：

    {
      "artifact": "output.dnm",
      "checksum": "sha256:...",
      "bbox": [116.1, 39.9, 116.5, 40.2],
      "statistics": {"vertices": 41234, "triangles": 82358, "area_m2": 12345678.5}
    }

判定规则：
- 整数视为计数，要求完全相等；
- 浮点数按 atol + rtol * |baseline| 判定；
- 字符串、布尔、null 完全相等；
- 对象键集合、数组长度必须一致。

退出码：0 通过，1 存在差异，2 输入错误。
"""

from __future__ import annotations

import argparse
import json
import math
import sys

MISSING = "<缺失>"
EXTRA = "<额外>"


def kind_of(value):
    if isinstance(value, bool):
        return "bool"
    if isinstance(value, int):
        return "int"
    if isinstance(value, float):
        return "float"
    if isinstance(value, str):
        return "str"
    if value is None:
        return "null"
    if isinstance(value, list):
        return "list"
    if isinstance(value, dict):
        return "dict"
    return "other"


def compare_number(base, cand, path, atol, rtol, diffs, counter):
    counter[0] += 1
    # 计数类指标（两个都是整数）要求精确相等
    if isinstance(base, int) and isinstance(cand, int):
        if base != cand:
            diffs.append((path, base, cand))
        return
    if not math.isclose(float(cand), float(base), rel_tol=rtol, abs_tol=atol):
        diffs.append((path, base, cand))


def compare(base, cand, path, atol, rtol, diffs, counter):
    kb, kc = kind_of(base), kind_of(cand)

    if kb != kc:
        numeric = kb in ("int", "float") and kc in ("int", "float")
        if numeric:
            compare_number(base, cand, path, atol, rtol, diffs, counter)
        else:
            diffs.append((path or "<root>", base, cand))
        return

    if kb in ("int", "float"):
        compare_number(base, cand, path, atol, rtol, diffs, counter)
        return

    if kb == "dict":
        counter[0] += 1
        for key, value in base.items():
            child = f"{path}.{key}" if path else key
            if key not in cand:
                diffs.append((child, value, MISSING))
                continue
            compare(value, cand[key], child, atol, rtol, diffs, counter)
        for key in cand:
            if key not in base:
                diffs.append((f"{path}.{key}" if path else key, EXTRA, cand[key]))
        return

    if kb == "list":
        counter[0] += 1
        if len(base) != len(cand):
            diffs.append((f"{path}.length" if path else "<root>.length",
                          len(base), len(cand)))
            return
        for index, value in enumerate(base):
            compare(value, cand[index], f"{path}[{index}]",
                    atol, rtol, diffs, counter)
        return

    counter[0] += 1
    if base != cand:
        diffs.append((path or "<root>", base, cand))


def main(argv=None):
    parser = argparse.ArgumentParser(description="比较两份兼容性指标 JSON")
    parser.add_argument("baseline", help="基线指标 JSON")
    parser.add_argument("candidate", help="候选指标 JSON")
    parser.add_argument("--atol", type=float, default=0.0, help="绝对容差")
    parser.add_argument("--rtol", type=float, default=0.0, help="相对容差")
    parser.add_argument("--max-diffs", type=int, default=20,
                        help="最多打印的差异条数")
    args = parser.parse_args(argv)

    try:
        with open(args.baseline, encoding="utf-8") as stream:
            baseline = json.load(stream)
        with open(args.candidate, encoding="utf-8") as stream:
            candidate = json.load(stream)
    except (OSError, json.JSONDecodeError) as exc:
        print(f"ERROR: 读取指标失败: {exc}", file=sys.stderr)
        return 2

    diffs = []
    counter = [0]
    compare(baseline, candidate, "", args.atol, args.rtol, diffs, counter)

    if not diffs:
        print(f"PASS: {counter[0]} 个指标一致（atol={args.atol}, rtol={args.rtol}）")
        return 0

    print(f"FAIL: {len(diffs)} 处指标超出容差（atol={args.atol}, rtol={args.rtol}）")
    for path, base_value, cand_value in diffs[: args.max_diffs]:
        print(f"  {path}: baseline={base_value!r} candidate={cand_value!r}")
    if len(diffs) > args.max_diffs:
        print(f"  ... 其余 {len(diffs) - args.max_diffs} 处省略")
    return 1


if __name__ == "__main__":
    sys.exit(main())
