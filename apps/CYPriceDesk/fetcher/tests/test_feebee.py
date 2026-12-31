"""Offline regression tests for the Feebee parser (moved from the sandbox site tests)."""
import base64
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import unittest

from feebee import image_address, make_search_url, parse_all_results, parse_feebee_results


def card(title, price, shop="Coupang 酷澎", href="/p/sample"):
    return (f'<div><a href="{href}">{title}</a><span>{price}</span>'
            f'<span>{shop}</span><a href="/go/x">前往購買</a></div>')


class FeebeeTests(unittest.TestCase):
    def setUp(self):
        self.url = make_search_url("3m 1530-1")

    def test_fixed_host_and_encoding(self):
        self.assertEqual(self.url, "https://feebee.com.tw/s/3m%201530-1/")

    def test_extract_only_coupang_prices(self):
        html = (card("3M 通氣膠帶 12捲", "259", "momo購物網") +
                card("3M 1530-1 紙膠帶 1個", "179") +
                card("3M 1530-1 紙膠帶 12捲 3盒", "395"))
        state, rows = parse_feebee_results(html, self.url)
        self.assertEqual(state, "ok")
        self.assertEqual([x["price"] for x in rows], [179, 395])
        self.assertEqual(rows[0]["title"], "3M 1530-1 紙膠帶 1個")
        self.assertTrue(rows[0]["url"].startswith("https://feebee.com.tw/p/"))

    def test_first_item_must_not_use_site_header_as_title(self):
        html = ('<header><a href="/">Feebee 飛比價格</a></header>'
                '<nav><a href="/s/3m/">熱門搜尋</a></nav>'
                + card("3M 1530-1 透氣紙膠帶 1個", "179"))
        status, rows = parse_feebee_results(html, self.url)
        self.assertEqual(status, "ok")
        self.assertEqual(rows[0]["title"], "3M 1530-1 透氣紙膠帶 1個")

    def test_missing_product_link_rejects_card(self):
        html = ('<header><a href="/">Feebee 飛比價格</a></header>'
                '<div>3M 1530-1 1個</div><span>175</span>'
                '<span>Coupang 酷澎</span><a>前往購買</a>')
        status, rows = parse_feebee_results(html, self.url)
        self.assertEqual((status, rows), ("no_price", []))

    def test_reject_promo_and_title_numbers(self):
        html = ('<a href="/p/x">3M 1530-1 一盒12捲</a>'
                '<span>促銷 99 元</span><span>Coupang 酷澎</span>'
                '<a>前往購買</a>')
        self.assertEqual(parse_feebee_results(html, self.url), ("no_price", []))

    def test_reject_other_merchants(self):
        self.assertEqual(parse_feebee_results(
            card("3M 1530-1 一盒", "250", "蝦皮商城"), self.url), ("no_match", []))

    def test_untrusted_link_falls_back_to_feebee_search(self):
        state, rows = parse_feebee_results(
            card("3M 1530-1 一盒", "300", href="javascript:alert(1)"), self.url)
        self.assertEqual(state, "ok")
        self.assertEqual(rows[0]["url"], self.url)

    def test_shopee_and_coupang_share_one_html_parser(self):
        html = (card("3M 1530-1 十二捲", "300", "蝦皮商城 - 瑞昌藥局") +
                card("3M 1530-1 一個裝", "175", "Coupang 酷澎") +
                card("3M 1530-1 十二入", "230", "蝦皮購物 - 亮亮生活") +
                card("3M 1530-1 十二入", "99", "momo購物網"))
        all_rows = parse_all_results(html, self.url)
        self.assertEqual([r["price"] for r in all_rows["shopee"][1]], [300, 230])
        self.assertEqual([r["price"] for r in all_rows["coupang"][1]], [175])
        self.assertEqual([r["merchant"] for r in all_rows["shopee"][1]],
                         ["蝦皮商城", "蝦皮購物"])
        self.assertEqual(all_rows["shopee"][1][1]["seller"], "亮亮生活")

    # ---- pictures (V1.14.0) ----
    ORIGINAL = "https://cf.shopee.tw/file/tw-11134207-abc123"

    def proxied(self, signature="sig-1", size="200", original=ORIGINAL):
        code = base64.urlsafe_b64encode(original.encode()).decode().rstrip("=")
        return f"https://img.feebee.tw/i/{signature}/{size}/{code}.webp"

    def picture_card(self, title, price, image, href="/p/1", shop="蝦皮購物 - 示範生活"):
        return f'<li><a href="{href}">{image}</a>' + card(title, price, shop, href) + "</li>"

    def test_picture_is_the_original_address_whatever_the_proxy_signature(self):
        self.assertEqual(image_address(self.proxied()), self.ORIGINAL)
        self.assertEqual(image_address(self.proxied("other", "400")), self.ORIGINAL)
        self.assertEqual(image_address(self.proxied(original=self.ORIGINAL + "_tn")), self.ORIGINAL)
        self.assertEqual(image_address("//cf.shopee.tw/file/x?w=200"), "https://cf.shopee.tw/file/x")

    def test_unusable_pictures_are_blank(self):
        for raw in ("", None, "data:image/gif;base64,AAAA", "javascript:alert(1)", "https://feebee.com.tw/img/loading.gif",
                    "https://img.feebee.tw/i/s/200/!!!.webp", "/logo.png", self.proxied(original="ftp://x/y"),
                    "https://img.feebee.tw/i/s/200/_____w.webp", "https://cf.shopee.tw/" + "a" * 600):
            self.assertEqual(image_address(raw), "", raw)

    def test_each_card_gets_its_own_picture(self):
        first, second = self.proxied(), self.proxied(original="https://cf.shopee.tw/file/second")
        html = ('<header><img src="https://feebee.com.tw/logo.png"></header>' +
                self.picture_card("3M 1530-1 十二捲裝", "300", f'<img src="/loading.gif" data-src="{first}">') +
                self.picture_card("3M 1530-1 六捲裝組", "200", f'<img src="{second}">', "/p/2") +
                card("3M 1530-1 沒有圖片", "100", "蝦皮購物 - 示範生活", "/p/3"))
        rows = parse_all_results(html, self.url)["shopee"][1]
        self.assertEqual([r["image"] for r in rows], [self.ORIGINAL, "https://cf.shopee.tw/file/second", ""])

    def test_ambiguous_pictures_are_left_out(self):
        a, b = self.proxied(original="https://cf.shopee.tw/file/a"), self.proxied(original="https://cf.shopee.tw/file/b")
        html = f'<img src="{a}"><a href="/ad"><img src="{b}"></a>' + card("3M 1530-1 十二捲裝", "300", "蝦皮購物 - 示範生活")
        self.assertEqual(parse_all_results(html, self.url)["shopee"][1][0]["image"], "")


if __name__ == "__main__":
    unittest.main()
