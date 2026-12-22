#!/usr/bin/env python3
"""
swiggy_sync.py - pull your own Swiggy order history into a local SQLite database.

Swiggy has no public API. This uses the same undocumented endpoint the website
itself calls (/dapi/order/all), authenticated with the session cookie from your
own logged-in browser. It only ever reads your own orders.

Setup
-----
1. Open https://www.swiggy.com/my-account in Chrome/Firefox while logged in.
2. DevTools > Application > Cookies > https://www.swiggy.com
3. Copy the value of the `_session_tid` cookie.
4. Save it:   echo '_session_tid=PASTE_VALUE_HERE' > swiggy_cookie.txt
   (or export SWIGGY_COOKIE='_session_tid=...')

Usage
-----
  python3 swiggy_sync.py                  # fetch new orders, stop once caught up
  python3 swiggy_sync.py --full           # walk the whole available history
  python3 swiggy_sync.py --watch 360      # re-check every 360 minutes, forever
  python3 swiggy_sync.py --from 2026-12-01 --to 2026-12-26  # sync an inclusive date range
  python3 swiggy_sync.py --export-only    # re-export from the DB, no network

Outputs (next to the DB, default ./swiggy/):
  swiggy.db            every order, raw JSON kept verbatim
  swiggy_orders.json   normalized, this is what the dashboard reads
  swiggy_items.csv     one row per dish, for spreadsheets

No third-party packages needed.
"""

import argparse
import csv
import json
import os
import re
import sqlite3
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone

ORDERS_URL = "https://www.swiggy.com/dapi/order/all"
UA = ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/125.0 Safari/537.36")


# --------------------------------------------------------------------------
# cookie
# --------------------------------------------------------------------------

def load_cookie(path):
    raw = os.environ.get("SWIGGY_COOKIE")
    if not raw and os.path.exists(path):
        with open(path) as fh:
            raw = fh.read()
    if not raw:
        sys.exit(
            f"No cookie found. Put it in {path} or set SWIGGY_COOKIE.\n"
            "See the setup notes at the top of this file."
        )
    raw = raw.strip()
    if "=" not in raw:                      # bare value pasted
        raw = "_session_tid=" + raw
    return raw


# --------------------------------------------------------------------------
# fetching
# --------------------------------------------------------------------------

def fetch_page(cookie, after_order_id=""):
    url = f"{ORDERS_URL}?order_id={after_order_id}"
    req = urllib.request.Request(url, headers={
        "Cookie": cookie,
        "User-Agent": UA,
        "Accept": "application/json",
        "Referer": "https://www.swiggy.com/my-account",
    })
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            body = resp.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        raise SystemExit(f"HTTP {e.code} from Swiggy. Your cookie has probably "
                         f"expired - grab a fresh one and try again.")
    except urllib.error.URLError as e:
        raise SystemExit(f"Network error: {e.reason}")

    if not body.strip():
        raise SystemExit("Swiggy returned an empty body. Usually means the "
                         "session cookie is stale or incomplete.")
    try:
        payload = json.loads(body)
    except json.JSONDecodeError:
        raise SystemExit("Swiggy returned something that isn't JSON (likely a "
                         "login page). Refresh your cookie.")

    # Swiggy answers 200 even for errors; the real status is in the body.
    if payload.get("statusCode") not in (0, None):
        raise SystemExit(f"Swiggy error: {payload.get('statusMessage', payload)}")

    return (payload.get("data") or {}).get("orders") or []


def order_local_date(o):
    """Return an order's local calendar date, or None when its timestamp is unknown."""
    normalized = normalize(o)
    epoch = normalized.get("epoch_ms")
    if epoch:
        return datetime.fromtimestamp(epoch / 1000).date()
    ts = normalized.get("order_time", "")
    try:
        return datetime.fromisoformat(ts.replace("Z", "+00:00")).astimezone().date()
    except (ValueError, TypeError):
        return None


def sync(conn, cookie, full=False, max_pages=80, stop_after_known=2,
         from_date=None, to_date=None):
    known = existing_ids(conn)
    last_id, page, new, consecutive_known = "", 0, 0, 0

    while page < max_pages:
        page += 1
        orders = fetch_page(cookie, last_id)
        if not orders:
            print(f"  page {page}: end of history")
            break

        if from_date and to_date:
            page_dates = [order_local_date(o) for o in orders]
            saved = added = 0
            for order, order_date in zip(orders, page_dates):
                if order_date and from_date <= order_date <= to_date:
                    order_id = str(order.get("order_id") or "")
                    if order_id:
                        if order_id not in known:
                            added += 1
                            known.add(order_id)
                        save_order(conn, order)  # refresh existing records too
                        saved += 1
            conn.commit()
            new += added
            print(f"  page {page}: {len(orders)} orders inspected, "
                  f"{saved} in range ({added} new)")

            # Order history is newest-first; once a page reaches before the
            # requested start date, older pages cannot contain target orders.
            dated = [d for d in page_dates if d is not None]
            if dated and min(dated) < from_date:
                print("  reached orders older than the requested range")
                break
        else:
            fresh = [o for o in orders if str(o.get("order_id")) not in known]
            for o in fresh:
                save_order(conn, o)
                known.add(str(o.get("order_id")))
            conn.commit()
            new += len(fresh)
            print(f"  page {page}: {len(orders)} orders, {len(fresh)} new")

        nxt = str(orders[-1].get("order_id") or "")
        if not nxt or nxt == last_id:
            break
        last_id = nxt

        if not (from_date and to_date) and not full:
            consecutive_known = consecutive_known + 1 if not fresh else 0
            if consecutive_known >= stop_after_known:
                print("  caught up")
                break
        time.sleep(1.2)          # be polite

    return new


# --------------------------------------------------------------------------
# storage
# --------------------------------------------------------------------------

SCHEMA = """
CREATE TABLE IF NOT EXISTS orders (
  order_id    TEXT PRIMARY KEY,
  order_time  TEXT,
  restaurant  TEXT,
  total       REAL,
  raw         TEXT NOT NULL,
  first_seen  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS orders_time ON orders(order_time);
"""


def open_db(path):
    conn = sqlite3.connect(path)
    conn.executescript(SCHEMA)
    return conn


def existing_ids(conn):
    return {r[0] for r in conn.execute("SELECT order_id FROM orders")}


def save_order(conn, o):
    n = normalize(o)
    conn.execute(
        "INSERT OR REPLACE INTO orders VALUES (?,?,?,?,?,?)",
        (n["order_id"], n["order_time"], n["restaurant"], n["total"],
         json.dumps(o, separators=(",", ":")),
         datetime.now(timezone.utc).isoformat(timespec="seconds")),
    )


# --------------------------------------------------------------------------
# normalizing
#
# Swiggy renames fields from time to time, so every lookup tries a few spellings
# and the raw payload is always kept in the DB. If a field goes missing, add its
# new name to the relevant tuple below rather than re-scraping.
# --------------------------------------------------------------------------

def pick(d, *keys, default=None):
    for k in keys:
        v = d.get(k)
        if v not in (None, "", []):
            return v
    return default


def num(v, default=0.0):
    if v is None:
        return default
    if isinstance(v, (int, float)):
        return float(v)
    m = re.search(r"-?\d+(?:\.\d+)?", str(v).replace(",", ""))
    return float(m.group()) if m else default


def charge(o, *labels):
    """Charges live in a dict keyed by human labels, and sometimes top level."""
    charges = o.get("charges") or {}
    lowered = {str(k).lower(): v for k, v in charges.items()}
    for lab in labels:
        if lab.lower() in lowered:
            return num(lowered[lab.lower()])
    return num(pick(o, *labels), 0.0)


def normalize(o):
    items = []
    for it in (o.get("order_items") or []):
        cat = it.get("category_details") or {}
        qty = num(pick(it, "quantity"), 1) or 1
        total = num(pick(it, "subtotal", "total", "final_price"))
        unit = num(pick(it, "base_price", "price"), total / qty if qty else 0)
        items.append({
            "name": (pick(it, "name", "item_name", default="Unknown") or "").strip(),
            "category": pick(cat, "category", default="") or "",
            "sub_category": pick(cat, "sub_category", default="") or "",
            "quantity": qty,
            "unit_price": round(unit, 2),
            "total": round(total or unit * qty, 2),
            "is_veg": str(pick(it, "is_veg", default="")) in ("1", "true", "True"),
        })

    grand = num(pick(o, "order_total", "net_total", "order_total_with_tip"))
    delivery = charge(o, "Delivery charges", "delivery_charges", "Delivery Fee")
    packing = charge(o, "Packing charges", "packing_charges", "Restaurant Packaging Charges")
    gst = charge(o, "GST", "Vat", "order_tax", "taxes")
    convenience = charge(o, "Convenience Fee", "Service Charges", "Platform fee")
    discount = num(pick(o, "order_discount", "order_discount_without_freebie",
                        "coupon_discount"))
    food = round(sum(i["total"] for i in items), 2)

    ts = str(pick(o, "order_time", "ordered_time", default="")).strip()
    epoch = None
    for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%dT%H:%M:%S", "%Y-%m-%d %H:%M"):
        try:
            epoch = int(datetime.strptime(ts[:19], fmt).timestamp() * 1000)
            break
        except ValueError:
            continue
    if epoch is None:
        epoch = int(num(pick(o, "order_time_epoch", "epoch"), 0)) or None

    return {
        "order_id": str(pick(o, "order_id", default="")),
        "order_time": ts,
        "epoch_ms": epoch,
        "restaurant": (pick(o, "restaurant_name", "restaurant",
                            default="Unknown") or "").strip(),
        "restaurant_id": str(pick(o, "restaurant_id", default="")),
        "area": pick(o, "restaurant_locality", "restaurant_area_name", default="") or "",
        "city": pick(o, "restaurant_city_name", "city_name", default="") or "",
        "cuisines": pick(o, "restaurant_cuisine", "cuisines", default=[]) or [],
        "total": round(grand or food + delivery + packing + gst - discount, 2),
        "food": food,
        "delivery_fee": delivery,
        "packing_fee": packing,
        "taxes": gst,
        "convenience_fee": convenience,
        "discount": discount,
        "payment": pick(o, "payment_method", "payment_method_involved", default="") or "",
        "status": pick(o, "order_status", "delivery_status", default="") or "",
        "items": items,
    }


# --------------------------------------------------------------------------
# exporting
# --------------------------------------------------------------------------

def export(conn, outdir):
    rows = [normalize(json.loads(r[0])) for r in
            conn.execute("SELECT raw FROM orders ORDER BY order_time DESC")]

    jpath = os.path.join(outdir, "swiggy_orders.json")
    with open(jpath, "w") as fh:
        json.dump(rows, fh, indent=1)

    cpath = os.path.join(outdir, "swiggy_items.csv")
    with open(cpath, "w", newline="") as fh:
        w = csv.writer(fh)
        w.writerow(["order_id", "order_time", "restaurant", "area", "dish",
                    "category", "quantity", "unit_price", "item_total",
                    "order_total", "delivery_fee", "packing_fee", "taxes",
                    "discount", "payment"])
        for o in rows:
            for i in o["items"] or [{}]:
                w.writerow([o["order_id"], o["order_time"], o["restaurant"],
                            o["area"], i.get("name", ""), i.get("category", ""),
                            i.get("quantity", ""), i.get("unit_price", ""),
                            i.get("total", ""), o["total"], o["delivery_fee"],
                            o["packing_fee"], o["taxes"], o["discount"],
                            o["payment"]])
    return rows, jpath, cpath


def summarize(rows):
    if not rows:
        print("Nothing stored yet.")
        return
    spend = sum(r["total"] for r in rows)
    times = sorted(r["order_time"] for r in rows if r["order_time"])
    print(f"\n{len(rows)} orders   Rs {spend:,.0f} total   "
          f"Rs {spend/len(rows):,.0f} average")
    if times:
        print(f"{times[0][:10]} to {times[-1][:10]}")
    top = {}
    for r in rows:
        top[r["restaurant"]] = top.get(r["restaurant"], 0) + r["total"]
    print("\nTop restaurants")
    for name, amt in sorted(top.items(), key=lambda kv: -kv[1])[:5]:
        print(f"  Rs {amt:>9,.0f}  {name}")


# --------------------------------------------------------------------------

def main():
    p = argparse.ArgumentParser(description=__doc__,
                                formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--dir", default="swiggy", help="where to keep the DB and exports")
    p.add_argument("--cookie-file", default="swiggy_cookie.txt")
    p.add_argument("--full", action="store_true",
                   help="walk the entire available history, not just new orders")
    p.add_argument("--watch", type=int, metavar="MINUTES",
                   help="keep running and re-sync on this interval")
    p.add_argument("--from", dest="from_date", metavar="YYYY-MM-DD",
                   help="inclusive start date; must be used with --to")
    p.add_argument("--to", dest="to_date", metavar="YYYY-MM-DD",
                   help="inclusive end date; must be used with --from")
    p.add_argument("--export-only", action="store_true", help="skip the network")
    args = p.parse_args()

    if bool(args.from_date) != bool(args.to_date):
        p.error("--from and --to must be supplied together")
    if args.from_date and args.to_date:
        try:
            from_date = datetime.strptime(args.from_date, "%Y-%m-%d").date()
            to_date = datetime.strptime(args.to_date, "%Y-%m-%d").date()
        except ValueError:
            p.error("dates must use YYYY-MM-DD format")
        if from_date > to_date:
            p.error("--from must be on or before --to")
    else:
        from_date = to_date = None

    os.makedirs(args.dir, exist_ok=True)
    conn = open_db(os.path.join(args.dir, "swiggy.db"))

    def once():
        if not args.export_only:
            cookie = load_cookie(args.cookie_file)
            print(f"[{datetime.now():%Y-%m-%d %H:%M}] syncing")
            n = sync(conn, cookie, full=args.full,
                     from_date=from_date, to_date=to_date)
            print(f"  {n} new order(s) stored")
        rows, jpath, cpath = export(conn, args.dir)
        print(f"  wrote {jpath}\n  wrote {cpath}")
        return rows

    if args.watch:
        while True:
            try:
                once()
            except SystemExit as e:
                print(f"  {e}")
            print(f"  sleeping {args.watch} min\n")
            time.sleep(args.watch * 60)
    else:
        summarize(once())


if __name__ == "__main__":
    main()
