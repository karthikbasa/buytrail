#!/usr/bin/env python3
"""
blinkit_sync.py — read-only export of your own Blinkit purchase history.

Uses a normal Chrome window and your logged-in Blinkit account. It does not
copy cookies, call cart/reorder/payment actions, or place orders.

Install once:
  python3 -m pip install playwright
  python3 -m playwright install chromium

Run:
  python3 blinkit_sync.py                                      # last 60 days, up to 50 inspected orders
  python3 blinkit_sync.py --from 2026-11-01 --to 2026-11-30   # November only
  python3 blinkit_sync.py --from 2026-11-01 --to 2026-11-30 --max-orders 120
  python3 blinkit_sync.py --days 30                           # last 30 days
  python3 blinkit_sync.py --export-only                        # rebuild JSON/CSV from local DB

Chrome opens for login. The script waits for you to confirm login before
requesting order history. It pauses between order details and stops on
repeated HTTP 429 rate limits.
The browser profile, SQLite DB and exports are stored under ./blinkit/ and
must remain local. Do not commit that folder.
"""
import argparse
import csv
import json
import os
import re
import sqlite3
import sys
import time
from datetime import date, datetime, timedelta
from pathlib import Path

from playwright.sync_api import sync_playwright, TimeoutError as PlaywrightTimeoutError

BASE = "https://blinkit.com"
HISTORY_PATH = "/v1/layout/order_history"
PROFILE_DIR = Path("blinkit/browser_profile")
DATA_DIR = Path("blinkit")
DB_PATH = DATA_DIR / "blinkit.db"
OUT_JSON = DATA_DIR / "blinkit_orders.json"
OUT_CSV = DATA_DIR / "blinkit_items.csv"

SCHEMA = """
CREATE TABLE IF NOT EXISTS orders (
  order_id TEXT PRIMARY KEY,
  order_date TEXT NOT NULL,
  status TEXT NOT NULL,
  total REAL NOT NULL,
  raw_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS orders_date ON orders(order_date);
"""

def money_value(value):
    if not isinstance(value, str):
        raise ValueError("Missing price text")
    current = re.sub(r"~~.*?~~", "", value)
    matches = list(re.finditer(r"([+-]?)₹\s*([\d,]+(?:\.\d{1,2})?)", current))
    if not matches:
        if current.strip().upper() == "FREE":
            return 0.0
        raise ValueError(f"Unrecognized price: {value!r}")
    m = matches[-1]
    amount = float(m.group(2).replace(",", ""))
    return -amount if m.group(1) == "-" else amount

def snippets(payload):
    if not isinstance(payload, dict) or payload.get("is_success") is not True:
        raise ValueError("Blinkit did not return successful authenticated data")
    rows = (payload.get("response") or {}).get("snippets")
    if not isinstance(rows, list):
        raise ValueError("Blinkit response layout changed: snippets missing")
    return rows

def parse_history_page(payload):
    rows = snippets(payload)
    cards = []
    for row in rows:
        if row.get("widget_type") != "order_history_container_vr":
            continue
        link = (((row.get("data") or {}).get("click_action") or {})
                .get("blinkit_deeplink") or {}).get("url")
        if not isinstance(link, str):
            raise ValueError("Order card has no detail link")
        from urllib.parse import urlparse, parse_qs
        u = urlparse(link)
        q = parse_qs(u.query)
        valid_route = (u.scheme == "grofers" and
                       ((u.hostname == "widgetized" and u.path == "/order_details_v2") or
                        (u.hostname == "track-order" and u.path in ("", "/"))))
        order_id = (q.get("order_id") or [""])[0]
        cart_id = (q.get("cart_id") or [""])[0]
        if not valid_route or not order_id.isdigit() or not cart_id.isdigit():
            raise ValueError("Unrecognized Blinkit order detail link")
        status = (((row.get("data") or {}).get("items") or [{}])[0]
                  .get("tracking") or {}).get("common_attributes", {}).get("order_status", "unknown")
        cards.append({
            "order_id": order_id,
            "status": str(status),
            "url": f"{BASE}/account/orders/{cart_id}/{order_id}"
        })
    pagination = (payload.get("response") or {}).get("pagination") or {}
    next_url = pagination.get("next_url")
    if next_url is not None and not isinstance(next_url, str):
        raise ValueError("Blinkit pagination format changed")
    return cards, bool(next_url)

def parse_date(placed_text, response_date):
    rel = re.match(r"^placed\s+(today|yesterday),", placed_text, re.I)
    if rel:
        local = response_date.astimezone().date()
        return (local if rel.group(1).lower() == "today" else local - timedelta(days=1)).isoformat()
    m = re.search(r"\b(\d{1,2})\s+([A-Za-z]{3})['’\s]+(\d{4}|\d{2})\b", placed_text)
    if not m:
        raise ValueError("Order date missing or unrecognized")
    year = int(m.group(3))
    if year < 100:
        year += 2000
    return date(year, ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"].index(m.group(2).title()) + 1, int(m.group(1))).isoformat()

def parse_order_detail(payload, card, response_date):
    rows = snippets(payload)
    placed = next((r.get("data", {}).get("subtitle2", {}).get("text")
                   for r in rows if r.get("data", {}).get("title", {}).get("text") == "Order placed"), None)
    if not isinstance(placed, str):
        raise ValueError("Order detail has no placed date")
    order_date = parse_date(placed, response_date)

    item_rows = [r for r in rows if r.get("widget_type") == "z_v3_image_text_snippet_type_30"]
    items = []
    for row in item_rows:
        d = row.get("data") or {}
        name = (d.get("title") or {}).get("text")
        quantity_text = (d.get("subtitle1") or {}).get("text")
        qty_match = re.match(r"^(.*?)\s+[x×]\s*(\d+)\s*$", str(quantity_text or ""), re.I)
        if not isinstance(name, str) or not name.strip() or not qty_match or int(qty_match.group(2)) < 1:
            raise ValueError("Item name or quantity could not be parsed")
        qty = int(qty_match.group(2))
        line_total = money_value((d.get("subtitle3") or {}).get("text"))
        if line_total < 0:
            raise ValueError("Negative item price is not supported")
        items.append({
            "name": name.strip(), "pack_size": qty_match.group(1).strip(),
            "quantity": qty, "unit_price": round(line_total / qty, 2),
            "line_total": round(line_total, 2)
        })

    count_text = next((r.get("data", {}).get("title", {}).get("text", "")
                       for r in rows if re.match(r"^\d+ items? in this order$",
                         r.get("data", {}).get("title", {}).get("text", ""), re.I)), "")
    if not items or int(re.match(r"^\d+", count_text).group()) != len(items):
        raise ValueError("Item list is incomplete or Blinkit changed its layout")

    bill = []
    for row in rows:
        if row.get("widget_type") != "cart_bill_item":
            continue
        d = row.get("data") or {}
        label = str((d.get("left_header") or {}).get("text") or "").strip()
        value = money_value((d.get("right_header") or {}).get("text"))
        bill.append({"label": label, "amount": round(value, 2)})
    item_total = next((x["amount"] for x in bill if x["label"].lower() == "item total"), None)
    if item_total is None and not any(x["label"].lower() == "product discount" for x in bill):
        item_total = next((x["amount"] for x in bill if x["label"].lower() == "mrp"), None)
    total = next((x["amount"] for x in bill if x["label"].lower() == "bill total"), None)
    if item_total is None or total is None:
        raise ValueError("Bill subtotal or final total missing")
    item_sum = round(sum(x["line_total"] for x in items), 2)
    if abs(item_sum - item_total) > 0.01:
        raise ValueError(f"Item lines ({item_sum}) do not reconcile with item total ({item_total})")
    fees = [x for x in bill if x["label"].lower() not in
            ("mrp", "product discount", "item total", "bill total")]
    if abs(round(item_total + sum(x["amount"] for x in fees), 2) - total) > 0.01:
        raise ValueError("Bill components do not reconcile with final total")

    return {
        "order_id": card["order_id"], "order_date": order_date,
        "placed_at": placed, "status": card["status"], "items": items,
        "item_subtotal": item_total, "fees": fees, "total": total,
    }

def response_json(response):
    try:
        return response.json()
    except Exception as exc:
        raise ValueError("Blinkit response was not valid JSON") from exc


class RateLimitError(RuntimeError):
    """Raised when Blinkit continues rate-limiting after one cautious retry."""


def retry_delay(response, default_seconds=60):
    """Respect Retry-After when available; otherwise wait conservatively."""
    value = response.headers.get("retry-after", "")
    try:
        seconds = int(value)
    except (TypeError, ValueError):
        seconds = default_seconds
    return max(1, min(seconds, 120))


def request_history_after_login(page):
    # The user has already logged in and is looking at the orders page.
    # A single reload triggers the authenticated history request.
    with page.expect_response(
        lambda r: HISTORY_PATH in r.url, timeout=30000
    ) as info:
        page.reload(wait_until="domcontentloaded", timeout=45000)
    return info.value


def open_history(page):
    page.goto(BASE + "/account/orders",
              wait_until="domcontentloaded", timeout=45000)

    input("Log in to Blinkit in Chrome and wait until your orders page is visible. Then press Enter here...")

    response = request_history_after_login(page)
    if response.status == 429:
        delay = retry_delay(response)
        print(f"Blinkit rate-limited order history (HTTP 429). Waiting {delay} seconds before one retry...")
        time.sleep(delay)
        response = request_history_after_login(page)

    if response.status == 429:
        raise RateLimitError(
            "Blinkit still returned HTTP 429 after one retry. Stop here and try again later."
        )
    if not response.ok:
        raise RuntimeError(
            f"Blinkit order history returned HTTP {response.status}"
        )
    return parse_history_page(response_json(response))


def read_detail(page, card):
    target = f"/v1/layout/order_details/{card['order_id']}"

    def fetch():
        with page.expect_response(lambda r: target in r.url, timeout=25000) as info:
            page.goto(card["url"], wait_until="domcontentloaded", timeout=45000)
        return info.value

    response = fetch()
    if response.status == 429:
        delay = retry_delay(response)
        print(f"Blinkit rate-limited order {card['order_id']}. Waiting {delay} seconds before one retry...")
        time.sleep(delay)
        response = fetch()

    if response.status == 429:
        raise RateLimitError(
            f"Blinkit still returned HTTP 429 for order {card['order_id']} after one retry."
        )
    if not response.ok:
        raise RuntimeError(
            f"Order {card['order_id']} detail returned HTTP {response.status}"
        )

    header_date = response.headers.get("date")
    try:
        response_date = datetime.strptime(
            header_date, "%a, %d %b %Y %H:%M:%S %Z"
        ).astimezone()
    except Exception:
        response_date = datetime.now().astimezone()
    return parse_order_detail(response_json(response), card, response_date)


def next_history_page(page):
    def trigger():
        with page.expect_response(
            lambda r: HISTORY_PATH in r.url, timeout=12000
        ) as info:
            page.evaluate("""() => {
              for (const el of [document.scrollingElement, ...document.querySelectorAll('.list, .page-layout')]) {
                if (el) el.scrollTop = el.scrollHeight;
              }
              window.scrollTo(0, document.body.scrollHeight);
            }""")
        return info.value

    try:
        response = trigger()
        if response.status == 429:
            delay = retry_delay(response)
            print(f"Blinkit rate-limited the next history page. Waiting {delay} seconds before one retry...")
            time.sleep(delay)
            response = trigger()
        if response.status == 429:
            raise RateLimitError(
                "Blinkit continued returning HTTP 429 while loading history. Stopping the sync."
            )
        if not response.ok:
            raise RuntimeError(
                f"Blinkit history pagination returned HTTP {response.status}"
            )
        return parse_history_page(response_json(response))
    except PlaywrightTimeoutError:
        return None


def db_open():
    conn = sqlite3.connect(DB_PATH)
    conn.executescript(SCHEMA)
    return conn

def save_order(conn, order):
    conn.execute("INSERT OR REPLACE INTO orders VALUES (?,?,?,?,?,?)", (
        order["order_id"], order["order_date"], order["status"], order["total"],
        json.dumps(order, ensure_ascii=False), datetime.now().astimezone().isoformat(timespec="seconds")
    ))

def export(conn):
    orders = [json.loads(r[0]) for r in conn.execute(
        "SELECT raw_json FROM orders ORDER BY order_date DESC, order_id")]
    OUT_JSON.write_text(json.dumps({"platform": "blinkit", "orders": orders}, ensure_ascii=False, indent=2), encoding="utf-8")
    with OUT_CSV.open("w", newline="", encoding="utf-8-sig") as f:
        w = csv.writer(f)
        w.writerow(["order_id", "order_date", "status", "item", "pack_size", "quantity",
                    "unit_price", "line_total", "item_subtotal", "fees", "order_total"])
        for order in orders:
            for item in order["items"]:
                w.writerow([order["order_id"], order["order_date"], order["status"],
                    item["name"], item["pack_size"], item["quantity"], item["unit_price"],
                    item["line_total"], order["item_subtotal"],
                    "; ".join(f'{x["label"]}: {x["amount"]}' for x in order["fees"]), order["total"]])
    return orders

def sync(conn, start_key, end_key, max_orders):
    with sync_playwright() as p:
        try:
            context = p.chromium.launch_persistent_context(
                str(PROFILE_DIR), channel="chrome", headless=False,
                viewport={"width": 390, "height": 844},
                args=["--disable-blink-features=AutomationControlled"]
            )
        except Exception as exc:
            raise RuntimeError(
                "Could not launch Chrome via Playwright. Install Playwright and ensure Google Chrome is installed."
            ) from exc

        detail_page = None
        try:
            history_page = context.pages[0] if context.pages else context.new_page()
            print("Chrome opened. Log in to Blinkit when prompted.")
            cards, has_more = open_history(history_page)
            detail_page = context.new_page()

            seen, warnings, matches = set(), [], []
            previous_date = "9999-12-31"
            chronological = True
            stop_due_to_rate_limit = False

            for page_index in range(50):
                new_count = 0
                for card in cards:
                    if card["order_id"] in seen:
                        continue
                    if len(seen) >= max_orders:
                        warnings.append(
                            "Inspection cap reached; rerun with a higher --max-orders value if needed."
                        )
                        break

                    seen.add(card["order_id"])
                    new_count += 1

                    # Pace detail requests. Reuse one tab rather than opening
                    # and closing a new tab for every order.
                    if len(seen) > 1:
                        time.sleep(8)

                    try:
                        order = read_detail(detail_page, card)
                    except RateLimitError as exc:
                        warnings.append(str(exc))
                        stop_due_to_rate_limit = True
                        break
                    except Exception as exc:
                        warnings.append(
                            f"Order {card['order_id']} could not be read/reconciled: {exc}"
                        )
                        continue

                    order_date = order["order_date"]
                    if order_date > previous_date:
                        chronological = False
                    previous_date = order_date

                    # Keep only the requested inclusive date range. Newer
                    # orders still need inspection to reach the requested
                    # start date in Blinkit's newest-first history.
                    if start_key <= order_date <= end_key:
                        matches.append(order)
                        save_order(conn, order)
                        conn.commit()

                    if chronological and order_date < start_key:
                        has_more = False
                        break

                if stop_due_to_rate_limit or len(seen) >= max_orders:
                    break
                if chronological and previous_date < start_key:
                    break
                if not has_more:
                    break
                if not new_count:
                    warnings.append("History pagination repeated orders without progress.")
                    break

                nxt = next_history_page(history_page)
                if nxt is None:
                    warnings.append("No next history response was observed; scan may be incomplete.")
                    break
                cards, has_more = nxt
            else:
                warnings.append("History page cap reached.")

            if warnings:
                print("\\nWarnings:")
                for warning in warnings:
                    print(" - " + warning)
            print(
                f"\\nInspected {len(seen)} orders; saved {len(matches)} in {start_key} to {end_key}."
            )
        finally:
            if detail_page is not None and not detail_page.is_closed():
                detail_page.close()
            context.close()

def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--from", dest="from_date", help="inclusive start date, YYYY-MM-DD")
    parser.add_argument("--to", dest="to_date", help="inclusive end date, YYYY-MM-DD")
    parser.add_argument("--days", type=int, choices=(30, 60, 90), default=60,
                        help="recent history window when --from/--to are omitted (default 60 days)")
    parser.add_argument("--max-orders", type=int, default=50,
                        help="maximum order details to inspect, including orders outside the requested range (default 50)")
    parser.add_argument("--export-only", action="store_true", help="export existing local database without opening Chrome")
    args = parser.parse_args()

    if bool(args.from_date) != bool(args.to_date):
        parser.error("provide both --from and --to, or neither")
    if args.from_date and args.to_date:
        try:
            start_date = date.fromisoformat(args.from_date)
            end_date = date.fromisoformat(args.to_date)
        except ValueError:
            parser.error("--from and --to must use YYYY-MM-DD dates")
        if start_date > end_date:
            parser.error("--from must be on or before --to")
        if end_date > date.today():
            parser.error("--to cannot be in the future")
    else:
        end_date = date.today()
        start_date = end_date - timedelta(days=args.days)

    if not 1 <= args.max_orders <= 200:
        parser.error("--max-orders must be between 1 and 200")

    start_key, end_key = start_date.isoformat(), end_date.isoformat()
    DATA_DIR.mkdir(exist_ok=True)
    if not args.export_only:
        conn = db_open()
        try:
            sync(conn, start_key, end_key, args.max_orders)
        finally:
            conn.close()
    conn = db_open()
    try:
        orders = export(conn)
    finally:
        conn.close()
    print(f"Exported {len(orders)} stored orders to {OUT_JSON} and {OUT_CSV}")
    print("Cancelled/refunded orders are retained with their status; exclude them from spend totals.")

if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        print("\nStopped by user.", file=sys.stderr)
        raise SystemExit(130)
    except Exception as exc:
        print(f"Blinkit sync failed: {exc}", file=sys.stderr)
        raise SystemExit(1)
