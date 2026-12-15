import base64
import json
import csv
import unittest
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile

from openpyxl import Workbook
from PIL import Image

from migrate import migrate, read_source


class MigrationTest(unittest.TestCase):
    def test_long_csv(self):
        with TemporaryDirectory() as tmp:
            for name in ("設定", "預設排版", "儲存排版"):
                with (Path(tmp) / (name + ".csv")).open("w", encoding="utf8", newline="") as f:
                    csv.writer(f).writerow(["名稱", "x" * 45000, "tail"])
            self.assertEqual(len(read_source(tmp)["設定"]["B1"].value), 45000)

    def test_split_images_and_slots(self):
        book = Workbook()
        settings = book.create_sheet("設定")
        defaults = book.create_sheet("預設排版")
        saves = book.create_sheet("儲存排版")
        image = Image.new("RGBA", (5, 4))
        image.putpixel((2, 1), (55, 66, 77, 255))
        stream = BytesIO()
        image.save(stream, "PNG")
        data = base64.b64encode(stream.getvalue()).decode()
        for row in range(1, 20):
            settings.cell(row, 2, "data:image/png;base64," + data[:25])
            settings.cell(row, 3, data[25:])
        layout = {"logo": {"left": 1.5, "top": 8, "angle": -9, "actualWidth": 20},
                  "showTaiwanLogo": False}
        for row in range(1, 14):
            defaults.cell(row, 2, json.dumps(layout))
            for slot in range(1, 5):
                saves.cell(row, slot + 1, json.dumps(dict(layout=layout, name="私人", thumb="abc")))
        with TemporaryDirectory() as tmp:
            out = Path(tmp) / "export"
            migrate(book, out)
            folder = out / "r2" / "studio"
            common = json.loads((folder / "manifest.json").read_bytes())
            self.assertEqual(len(common["layouts"]), 13)
            self.assertEqual(len(common["assets"]), 9)
            self.assertEqual(common["layouts"][4]["mode"], "layout_1_select")
            self.assertNotIn("私人", str(common))
            self.assertFalse((folder / "bg2.png").exists())
            with Image.open(folder / "logo.png") as badge, Image.open(folder / "bg.png") as bg:
                self.assertEqual(badge.size, (1, 1))
                self.assertEqual(bg.size, (5, 4))
            with ZipFile(out / "personal.zip") as archive:
                personal = json.loads(archive.read("manifest.json"))
                self.assertEqual(len(personal["assets"]), 10)
                self.assertEqual(len(personal["layouts"]), 52)
                last = personal["layouts"][-1]
                self.assertEqual(last["id"], "gallery_layout_4:4")
                self.assertEqual(last["layers"][0]["rotation"], -9)
                self.assertEqual(last["layers"][0]["width"], 20)
                self.assertFalse(last["flags"]["showTaiwanLogo"])
                self.assertEqual(last["thumbnail"], "abc")
