"""Build one-file Cao Quan Bei reference atlas and searchable indexes.

Run from the repository root with Pillow installed. The generated PDF is
supplementary: an agent may claim exact glyph comparison only if the relevant
atlas page is actually visible in its current context.
"""

from __future__ import annotations

import csv
import json
from collections import defaultdict
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont, ImageOps

ROOT = Path(__file__).resolve().parents[2]
DATA = ROOT / "public" / "data"
OUT = ROOT / "skill-pack" / "knowledge"
FONT_PATH = "/System/Library/Fonts/Supplemental/Songti.ttc"
COLS, ROWS = 7, 8
PER_PAGE = COLS * ROWS
PAGE_W, PAGE_H = 1654, 2339
MARGIN_X, TOP, CELL_W, CELL_H = 72, 148, 216, 255


def font(size: int, index: int = 0):
    return ImageFont.truetype(FONT_PATH, size=size, index=index)


def make_page(items: list[dict], page_no: int, total_pages: int) -> Image.Image:
    page = Image.new("RGB", (PAGE_W, PAGE_H), "#f8f3e8")
    draw = ImageDraw.Draw(page)
    draw.text((MARGIN_X, 38), "《曹全碑》原碑字形索引", fill="#1f1915", font=font(40))
    draw.text((PAGE_W - 330, 52), f"第 {page_no} / {total_pages} 页", fill="#766857", font=font(25))
    draw.text((MARGIN_X, 92), "编号对应 chars.json 的 1-based 位置；残损是拓本现状，不是练写目标。", fill="#766857", font=font(22))

    for pos, item in enumerate(items):
        row, col = divmod(pos, COLS)
        x = MARGIN_X + col * CELL_W
        y = TOP + row * CELL_H
        draw.rectangle((x, y, x + CELL_W - 12, y + CELL_H - 14), fill="#fffdf7", outline="#d3c6ae", width=2)
        raw = Image.open(DATA / item["raw"]).convert("L")
        raw = ImageOps.autocontrast(raw, cutoff=1)
        raw = raw.resize((176, 176), Image.Resampling.LANCZOS)
        tile = Image.new("RGB", raw.size, "white")
        tile.paste(Image.merge("RGB", (raw, raw, raw)))
        page.paste(tile, (x + 14, y + 13))
        label = f'{item["i"] + 1:03d}  {item["char"]}'
        draw.text((x + 15, y + 196), label, fill="#1f1915", font=font(27))
        py = item.get("pinyin") or ""
        if py:
            draw.text((x + 15, y + 225), py[:18], fill="#887763", font=font(18))
    return page


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    data = json.loads((DATA / "chars.json").read_text(encoding="utf-8"))
    chars = data["chars"]
    total_pages = (len(chars) + PER_PAGE - 1) // PER_PAGE
    pages = []
    for page_index in range(total_pages):
        start = page_index * PER_PAGE
        pages.append(make_page(chars[start : start + PER_PAGE], page_index + 1, total_pages))

    pdf_path = OUT / "caoquanbei-atlas.pdf"
    pages[0].save(pdf_path, "PDF", save_all=True, append_images=pages[1:], resolution=150, quality=90)

    by_char: dict[str, list[dict]] = defaultdict(list)
    for item in chars:
        by_char[item["char"]].append(item)
    with (OUT / "caoquanbei-character-index.csv").open("w", encoding="utf-8-sig", newline="") as handle:
        writer = csv.writer(handle)
        writer.writerow(["char", "pinyin", "occurrence_count", "positions_1_based", "primary_position", "atlas_pages"])
        for char, occurrences in by_char.items():
            primary = max(occurrences, key=lambda item: float(item.get("q") or 0))
            positions = [item["i"] + 1 for item in occurrences]
            atlas_pages = sorted({(position - 1) // PER_PAGE + 1 for position in positions})
            writer.writerow([
                char,
                primary.get("pinyin") or "",
                len(occurrences),
                " ".join(map(str, positions)),
                primary["i"] + 1,
                " ".join(map(str, atlas_pages)),
            ])

    full_text = data.get("text") or "".join(item["char"] for item in chars)
    (OUT / "caoquanbei-full-text.txt").write_text(
        "《曹全碑》本地语料全文（849字）\n"
        "说明：当前拓本字形收录840个；末九字‘中平二年十月丙辰造’无对应字形。\n\n"
        + full_text
        + "\n",
        encoding="utf-8",
    )
    print(f"atlas: {pdf_path} ({total_pages} pages)")
    print(f"unique chars: {len(by_char)}, occurrences: {len(chars)}")


if __name__ == "__main__":
    main()
