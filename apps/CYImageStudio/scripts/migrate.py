"""Offline migration of the three legacy worksheets. No network or R2 credentials."""
import argparse
import base64
import json
import csv
from datetime import datetime, timezone
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile, ZIP_DEFLATED

from openpyxl import Workbook, load_workbook
from PIL import Image

MODES = ["layout_1", "layout_1_exclusive", "layout_2_bs", "layout_2_sb", "layout_1_select",
         *(f"spec_layout_{i}" for i in range(1, 5)), *(f"gallery_layout_{i}" for i in range(1, 5))]
KEYS = ["bg", "logo", "exclusive", "select", "spec_bg",
        *(f"gallery_bg{i}" for i in range(1, 5)), *(f"gallery_badge{i}" for i in range(1, 5)),
        "bg2", "bg3", "bg4", "spec_bg2", "spec_bg3", "spec_bg4"]
BADGES = {"logo", "exclusive", "select", *KEYS[9:13]}


def record(key, owner, now, **fields):
    return dict(version=1, id=key, owner=owner, createdAt=now, updatedAt=now, **fields)


def convert_layout(raw, mode, slot, now):
    saved = json.loads(raw)
    data = saved.get("layout", saved)
    layers, flags = [], {}
    for key, value in data.items():
        if isinstance(value, bool):
            flags[key] = value
        elif value is not None:
            layers.append(dict(id=key, x=value["left"], y=value["top"],
                               scaleX=value.get("scaleX", 1), scaleY=value.get("scaleY", 1),
                               rotation=value.get("angle", 0), width=value.get("actualWidth"),
                               height=value.get("actualHeight")))
    return record(f"{mode}:{slot}", "local" if slot else "company", now,
                  mode=mode, slot=slot, canvas=dict(width=1080, height=1080),
                  layers=layers, flags=flags, name=saved.get("name", "")[:15],
                  legacyTime=saved.get("dt"), thumbnail=saved.get("thumb") if slot else None)


def migrate(book, output):
    output = Path(output).resolve()
    if any((p / ".git").exists() for p in output.parents):
        raise ValueError("請輸出到 Git 工作目錄以外")
    if output.exists():
        raise FileExistsError(output)
    now = datetime.now(timezone.utc).isoformat()
    shared = dict(version=1, assets=[], layouts=[])
    personal = dict(version=1, assets=[], layouts=[], works=[])
    with TemporaryDirectory(dir=output.parent) as tmp:
        root = Path(tmp)
        public_assets = root / "r2" / "studio"
        public_assets.mkdir(parents=True)
        with ZipFile(root / "personal.zip", "w", ZIP_DEFLATED) as backup:
            for row, key in enumerate(KEYS, 1):
                chunks = [c.value for c in book["設定"][row][1:] if c.value]
                if not chunks:
                    continue
                payload = "".join(chunks).split(",", 1)[-1]
                with Image.open(BytesIO(base64.b64decode("".join(payload.split()), validate=True))) as src:
                    image = src.convert("RGBA")
                if key in BADGES:
                    box = image.getchannel("A").getbbox()
                    if not box:
                        raise ValueError(f"設定第 {row} 列標章完全透明")
                    image = image.crop(box)
                stream = BytesIO()
                image.save(stream, "PNG", optimize=True)
                filename = key + ".png"
                common = key in BADGES or key in ("bg", "spec_bg")
                if common:
                    (public_assets / filename).write_bytes(stream.getvalue())
                else:
                    backup.writestr(filename, stream.getvalue())
                target = shared if common else personal
                target["assets"].append(record(key, "company" if common else "local", now,
                                               path=filename, width=image.width, height=image.height))
            saves = book["儲存排版"] if "儲存排版" in book else book["排版"]
            for row, mode in enumerate(MODES, 1):
                for slot in range(5):
                    sheet = saves if slot else book["預設排版"]
                    cell = sheet.cell(row, slot + 1 if slot else 2)
                    if cell.value:
                        target = personal if slot else shared
                        try:
                            target["layouts"].append(convert_layout(cell.value, mode, slot, now))
                        except (TypeError, ValueError, KeyError, AttributeError):
                            raise ValueError(f"{sheet.title} {cell.coordinate} 排版格式錯誤") from None
            backup.writestr("manifest.json", json.dumps(personal, ensure_ascii=False))
        (public_assets / "manifest.json").write_text(json.dumps(shared, ensure_ascii=False), encoding="utf8")
        root.rename(output)


def read_source(path):
    # GAS stores 45,000 characters per cell, beyond Excel's 32,767 limit.
    # Write CSV values directly to the worksheet adapter without Excel serialization.
    path = Path(path)
    if not path.is_dir():
        return load_workbook(path, data_only=True)
    book = Workbook()
    for title in ("設定", "預設排版", "儲存排版"):
        sheet = book.create_sheet(title)
        with (path / (title + ".csv")).open(encoding="utf-8-sig", newline="") as src:
            for i, row in enumerate(csv.reader(src), 1):
                for j, value in enumerate(row, 1):
                    if value:
                        # openpyxl's public cell setter truncates at the XLSX limit.
                        sheet.cell(i, j)._value = value
    return book


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("source")
    parser.add_argument("output")
    args = parser.parse_args()
    migrate(read_source(args.source), args.output)
