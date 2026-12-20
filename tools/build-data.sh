#!/bin/sh
# 由 data/*.json 生成 data/data.js（file:// 本地预览降级数据源）
# 用法：在站点根目录执行 sh tools/build-data.sh
set -e
cd "$(dirname "$0")/.."
python3 - <<'PY'
import json, pathlib
pairs = [
    ("site","site"),("banner","banner"),("news","news"),("timeline","timeline"),
    ("people","people"),("zones","zones"),("events","events"),
    ("mod-list","modList"),("mod-timeline","modTimeline"),("wiki","wiki"),
    ("faq","faq"),("org","org"),("surveys","surveys"),
    ("emergency","emergency"),("groups","groups"),("archive","archive"),("ui","ui"),
]
out = ["/* 自动生成：本地/降级数据源。改完 data/*.json 后执行 sh tools/build-data.sh */",
       "window.__XY_DATA__ = window.__XY_DATA__ || {};"]
for name, key in pairs:
    p = pathlib.Path("data") / (name + ".json")
    if not p.exists():
        continue
    data = json.loads(p.read_text(encoding="utf-8"))
    out.append(f"window.__XY_DATA__[{json.dumps(key)}] = " + json.dumps(data, ensure_ascii=False, separators=(",", ":")) + ";")
# 史书体积大：单独一个键，仍打进内置源（失败时由主逻辑回退到 fetch）
h = pathlib.Path("data/history-volumes.json")
if h.exists():
    data = json.loads(h.read_text(encoding="utf-8"))
    out.append('window.__XY_DATA__["historyVolumes"] = ' + json.dumps(data, ensure_ascii=False, separators=(",", ":")) + ";")
pathlib.Path("data/data.js").write_text("\n".join(out) + "\n", encoding="utf-8")
print("data.js 生成完成：%d 字节" % pathlib.Path("data/data.js").stat().st_size)
PY
