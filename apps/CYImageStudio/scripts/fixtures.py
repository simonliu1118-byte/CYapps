"""Generate a synthetic workbook or check local browser exports. Never reads production files."""
import sys
from io import BytesIO
from pathlib import Path
from zipfile import ZipFile

from openpyxl import Workbook
from PIL import Image

folder = Path("artifacts")
folder.mkdir(exist_ok=True)
if "check" not in sys.argv:
    book = Workbook()
    book.active.append(["商品名稱", "圖片檔名"])
    book.active.append(["Excel商品", "a.png"])
    book.save(folder / "products.xlsx")
else:
    with ZipFile(folder / "out.zip") as archive:
        sizes = []
        for name in archive.namelist():
            with Image.open(BytesIO(archive.read(name))) as img:
                assert img.format == "PNG"
                sizes.append(img.size)
        assert sorted(sizes) == [(1000, 1000)] * 2 + [(1080, 1080)] * 2
    with Image.open(folder / "single.jpg") as img:
        assert img.format == "JPEG" and img.size == (1080, 1080)
    print("PNG ZIP and JPEG dimensions OK")
