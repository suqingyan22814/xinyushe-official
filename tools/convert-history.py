#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把《雨群编年体发展史（青城版 V1.49）》docx 转成数据文件

用法：python3 tools/convert-history.py
输出：
  data/history-volumes.json   四卷对外版（content），不含全本
  source/history-full-v1.49.json  全本原文（仅供登录后接口使用，不进公开站点）
  source/history-preview.html     调试用预览
规则：
  卷首        卷[一二三四]：xxx      -> 卷标题
  章          初代史：/二代史：…     -> h5.history-chapter-title
  时期        ‖xxx‖                 -> h5.history-period
  月份分隔    —【x月】—             -> div.history-month
  序言        序言                   -> div.history-comment（紧随其后的两段并入）
  附录        正文结束后的「未完待续…… / Mod项目年表 / 【…】」 -> 卷四附录
"""
import json
import re
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "source" / "雨群史-内参版-V1.49.docx"
OUT = ROOT / "data" / "history-volumes.json"
FULL_OUT = ROOT / "source" / "history-full-v1.49.json"
DEBUG = ROOT / "source" / "history-preview.html"

VOLUME_TITLES = {
    "卷一": "卷一：草创（2022.6-2022.12）",
    "卷二": "卷二：动荡与黄金时期（2023.1-2023.8）",
    "卷三": "卷三：衰落与重构尝试（2023.9-2025.7）",
    "卷四": "卷四：群聊的新生（2025.7.26～至今）",
}


TERM_FIX = {"通告处": "通报处"}


def _term_fix_one(t: str) -> str:
    for a, b in TERM_FIX.items():
        t = t.replace(a, b)
    return t



# 对外版改写规则：只保留事实与时间，把人身攻讦式原话改为间接叙述，
# 涉及个人健康与账号受限的表述略写。全本（full）逐字保留原文。
REWRITES = [
    ("就莫名其妙的瞅他瞅这烦了吧唧我就他个妈就想骂他。我不知道我啥精神啊",
     "对某些成员的言行颇为不耐"),
    ("你不管熟不熟的张口就是你不是赛人，活你妈呢",
     "不熟也张口就做人籍判断，措辞激烈"),
    ("先给青妈（指青喧）管理，让青妈把他看不顺眼的全给干掉。出事我担着（两个呲牙笑的表情），稳定高于一切（两个呲牙笑的表情）",
     "以玩笑口吻主张让青喧先接管五区、把看不顺眼的人清理掉，称出事他担着、稳定高于一切"),
    ("“同性恋讲白了就是有病啊，你同就同吧，也没人说你，还搁这宣传上了，被查了就受着🙏被骂了也受着。”的歧视性观点",
     "歧视性言论"),
    ("自己因为玩了烈焰升腾模组被请去喝茶了，被迫退群退圈",
     "自己因模组相关问题受到外部压力，被迫退群退圈"),
    ("本人因个人健康问题", "本人因个人原因"),
    ("青喧一系列账号被封禁", "青喧的一系列账号出现异常、无法正常使用"),
    ("统筹院黑料并发", "统筹院内部调侃不断"),
    ("青喧因健康问题宣布暂时停止接收信息", "青喧因个人原因宣布暂时停止接收信息"),
]


def to_public(text: str) -> str:
    for a, b in REWRITES:
        text = text.replace(a, b)
    return text


# ─────────────────────────────────────────────
# V1.49 对外版特殊处理（12·5 长文 + 12·19 声明）
# 全本（full）逐字保留 docx 原文，不受这里影响。
# ─────────────────────────────────────────────
PUBLIC_SKIP_PREFIXES = [
    "须先讲公道：",
    "其一，权责倒置。",
    "其二，规则没有成文。",
    "其三，议事没有程序。",
    "其四，管理员没有纪律。",
    "其五，事实核查为零",
    "其六，事后无复盘",
    "其七，监督没有渠道。",
    "其八，",
    "其九，历史既视感：",
    "《雨群史》已经反复证明：",
]

PUBLIC_584_PREFIX = "5日，青喧账号以传播违法违规信息"
PUBLIC_584_TEXT = (
    "5日，青喧账号遭到平台封禁，新雨社枢密院被迫解散，中枢完全瘫痪，初步怀疑与模组更新、文件收拢等有关。"
    "十五区抵达1000人。二十区抵达600人。晚间，周天子就交易买卖等相关措施召开讨论。"
    "会议未形成正式决议，也未就资源收拢维护、中枢善后作出安排，讨论中与随后转为多人争执，无果而终。"
    "此事被青喧视为新雨社管理体系病灶发作得最难看的一次。"
)

# 中性事实 + 浓缩的一条「批条」
PUBLIC_INSERT_AFTER_584 = [
    ("p", "会后复盘指出：天子的风控立场并非全无道理——交易、仿币、诈骗等风险在雨群历史上有前车之鉴；"
          "青喧本人亦认可「游戏群不是交易群」与「禁止公开交易、私聊风险自担、骚扰即踢、群主裁量」的底线。"),
    ("p", "但此次管理群议事没有主持、议程、表决、纪要与公告，规则未成文，对「卖币」「卖邮票」「卖片」「诈骗」既无定义也无处罚标准；"
          "权责倒置，平台追责只追群主，口头支持者无法「负全责」；个别管理员以情绪和威胁代替沟通；事后无复盘、无修复，监督缺少渠道。"),
    ("p", "青喧认为，问题不在是否严管，而在管理方式：有「青色恐怖」的脾气，没有「青喧秩序」的章法；有屠戮派的焦虑，没有屠戮派的执行力。"),
    ("batch", "【批条】风控有理，乱咬有过。真正负责不是骂赢，而是把规则、权责、证据与善后落地：禁公开交易、私聊风险自担、骚扰即踢、群主裁量。"),
]

PUBLIC_596_PREFIX = "所以，青喧最终给出的结论是："
PUBLIC_596_TEXT = (
    "青喧同时决定：待本次群史、网站更新完毕，转为挂职（保留常务副总管职务，能管但懒得管），"
    "不再负责资源收纳、群聊秩序管理与一切统筹善后之责；中枢管理机构枢密院正式解散，靖枢堂正式隐退，十六区封存，"
    "特区仅挂名保持独立；青城版群史、青式胡说与《君役天下》亦随此终章。"
)


def public_block(kind, text):
    """返回对外版替换后的 [(kind, text), ...] 列表；空列表表示整段跳过。"""
    if any(text.startswith(p) for p in PUBLIC_SKIP_PREFIXES):
        return []
    out = []
    if text.startswith(PUBLIC_584_PREFIX):
        out.append((kind, PUBLIC_584_TEXT))
        out.extend(PUBLIC_INSERT_AFTER_584)
        return out
    if text.startswith(PUBLIC_596_PREFIX):
        out.append((kind, PUBLIC_596_TEXT))
        return out
    out.append((kind, to_public(text)))
    return out


def has_cjk(s: str) -> bool:
    return any("\u4e00" <= ch <= "\u9fff" for ch in s)


def load_paragraphs(path: Path):
    z = zipfile.ZipFile(path)
    xml = z.read("word/document.xml").decode("utf-8", "ignore")
    paras = []
    for seg in re.split(r"</w:p>", xml):
        text = "".join(re.findall(r"<w:t[^>]*>(.*?)</w:t>", seg, re.S))
        text = re.sub(r"<[^>]+>", "", text).strip()
        if text:
            paras.append(text)
    return paras


def apply_term_fix(t: str) -> str:
    return _term_fix_one(t)


def esc(s: str) -> str:
    return (s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;"))


def main():
    paras = load_paragraphs(SRC)
    # 去掉首行书名
    if paras and "编年体发展史" in paras[0]:
        paras = paras[1:]

    volumes = []          # [{title, blocks}]
    cur = None
    appendix = []         # 附录段落
    in_appendix = False
    expect_preface = False

    for raw in paras:
        line = raw

        # 卷
        m = re.match(r"^(卷[一二三四五六七八九十]+)：(.+)$", line)
        if m and has_cjk(m.group(2)):
            key = m.group(1)
            title = VOLUME_TITLES.get(key) or line
            cur = {"title": title, "blocks": [], "chars": 0}
            volumes.append(cur)
            continue

        # 正文结束标记之后进入附录
        if line.startswith("未完待续"):
            in_appendix = True
            appendix.append(line)
            continue
        if in_appendix:
            appendix.append(line)
            continue

        if cur is None:
            continue

        # 序言
        if line == "序言":
            expect_preface = True
            continue

        # 章
        if re.match(r"^(初代史|二代史|三代史|四代史|五代史|六代史)：", line):
            cur["blocks"].append(("chapter", line))
            continue

        # 时期
        if re.match(r"^‖.+‖$", line):
            cur["blocks"].append(("period", line))
            continue

        # 月份
        if re.match(r"^—【.+】—$", line):
            cur["blocks"].append(("month", line))
            continue

        if expect_preface:
            cur["blocks"].append(("comment", line))
            expect_preface = False
            continue

        cur["blocks"].append(("p", line))

    # 追加附录到卷四
    if appendix and volumes:
        blocks = []
        i = 0
        while i < len(appendix):
            a = appendix[i]
            if a.startswith("未完待续"):
                blocks.append(("end", a))
            elif re.match(r"^【.+】$", a) or a == "Mod项目年表":
                blocks.append(("chapter", a))
            elif re.match(r"^- ", a):
                blocks.append(("li", a[2:].strip()))
            elif a.startswith("（2026.6.5）"):
                blocks.append(("comment", a))
            else:
                # 【当前管理架构】下的四行归入 li
                prev = [b for b in blocks]
                if prev and prev[-1][0] in ("li", "end") and ("管理架构" in "".join(x for _, x in prev[-6:])):
                    blocks.append(("li", a))
                else:
                    blocks.append(("p", a))
            i += 1
        volumes[-1]["blocks"].extend(blocks)

    # 生成 HTML：full 逐字，public 应用对外版规则
    def render(blocks, public=False):
        parts = []
        opened = False
        for kind, raw in blocks:
            seq = public_block(kind, apply_term_fix(raw)) if public else [(kind, apply_term_fix(raw))]
            for k, text in seq:
                if k == "chapter":
                    if opened:
                        parts.append("</div>")
                    parts.append(f'<div class="history-chapter"><h5>{esc(text)}</h5>')
                    opened = True
                elif k == "period":
                    parts.append(f'<h5 class="history-period">{esc(text)}</h5>')
                elif k == "month":
                    parts.append(f'<div class="history-month">{esc(text)}</div>')
                elif k == "comment":
                    parts.append(f'<div class="history-comment">{esc(text)}</div>')
                elif k == "batch":
                    parts.append(f'<div class="history-batch">{esc(text)}</div>')
                elif k == "li":
                    parts.append(f'<div class="history-li">· {esc(text)}</div>')
                elif k == "end":
                    parts.append(f'<div class="history-end">{esc(text)}</div>')
                else:
                    parts.append(f"<p>{esc(text)}</p>")
        if opened:
            parts.append("</div>")
        return "".join(parts).strip()

    data = []
    full_data = []
    for vol in volumes:
        pub_html = render(vol["blocks"], public=True)
        full_html = render(vol["blocks"], public=False)
        data.append({
            "title": vol["title"],
            "content": pub_html,
            "chars": len(re.sub(r"<[^>]+>", "", pub_html)),
        })
        full_data.append({"title": vol["title"], "full": full_html})

    OUT.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    FULL_OUT.write_text(json.dumps(full_data, ensure_ascii=False), encoding="utf-8")
    DEBUG.write_text(
        "<!doctype html><meta charset='utf-8'><title>全本预览</title>"
        "<style>body{max-width:820px;margin:2rem auto;font:15px/1.9 sans-serif}"
        "h5{margin:1.6em 0 .6em;font-size:15px}"
        ".history-month{margin:1.4em 0;color:#a03;font-weight:700;font-size:14px}"
        ".history-comment{background:#f7f4ee;border-left:3px solid #a03;padding:.7em 1em;margin:1em 0}"
        ".history-end{text-align:center;color:#888;margin:2em 0}</style>"
        + "".join(f"<h2>{esc(d['title'])}</h2>{d['content']}" for d in data),
        encoding="utf-8",
    )
    print(f"全本原文：{FULL_OUT}（{FULL_OUT.stat().st_size // 1024} KB）")
    for v, d in zip(volumes, data):
        print(f"{d['title']:<34} 字符 {d['chars']:>6}  HTML {len(d['content']):>7}")
    print(f"\n合计字符 {sum(d['chars'] for d in data)}，写入 {OUT}")


if __name__ == "__main__":
    main()