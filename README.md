# Buytrail — local MVP

A local-first prototype with a Chrome extension (Manifest V3) and a React/Vite dashboard.

## Amazon capture flow

1. Open Amazon.in → **Your Orders** and choose the date range you want to capture.
2. Click the extension icon → **Capture orders**.
3. The extension reads order IDs from the currently loaded order list, then visits each discovered **View order details / order summary** link sequentially.
4. It extracts visible product names, seller names, quantities when shown, and item prices; then restores the original Your Orders URL.
5. It downloads one JSON file for import into the dashboard.

Capture is initiated by you, operates only on the active Amazon.in tab, and processes one summary at a time with pauses. It does not collect credentials, call private APIs, bypass access controls, or upload data. Amazon page structure can change, so some orders may be reported as missing a summary link or item prices. Review Amazon's applicable terms before using automated page navigation. If the extension cannot find a summary link, that order remains in the export with its original list-page data and a diagnostic status.

## Dashboard

Requirements: Node.js 20+ and npm.

```bash
cd dashboard
npm install
npm run dev
```

Open the local URL printed by Vite (usually http://localhost:5173), then import the downloaded JSON.

## Load / update the Chrome extension

1. Open `chrome://extensions`.
2. Enable **Developer mode**.
3. Click **Load unpacked** and select the `extension` folder (or click **Reload** if already installed).
4. Open Amazon.in → Your Orders.
5. Click the extension icon and choose **Capture orders**.

## Known limitations

- Amazon.in markup and navigation URLs vary. The extension uses conservative selectors and may need tuning against the exact DOM in your account.
- Item prices are taken from the rendered order-summary page when detected. Missing prices remain null; order totals are not distributed across items.
- Quantity defaults to 1 when the summary does not expose it. Verify multi-quantity products before relying on per-unit analytics.
- The extension follows the available Your Orders pagination during capture, subject to Amazon page structure and the built-in page safety limit.
- The dashboard is local to this browser profile. No cloud sync is configured.


## v0.4 validation focus

The order-list extractor now restricts capture to verified order-card containers (`.order-card`, `.a-box-group.order`, or `[data-order-id]`) and requires an Amazon order ID plus order-header text. It no longer scans generic `.order` elements or page-wide product links, which can include recommendations and Buy Again modules. Pagination is intentionally not automated yet: validate the first page's order count and totals before expanding capture.


## v0.5 extraction change

The extension now treats the order-details page as navigation only. For each order it opens the Invoice dropdown and looks for the exact `Printable Order Summary` option. Product extraction runs only after that printable summary is identified; it does not use product links from the order-details page, recommendations, Buy Again, or sponsored modules. If the option or item rows cannot be identified, the order is left with no products and a diagnostic status rather than guessing. This is an initial DOM-based implementation and should be validated against a live Amazon.in order page.


## v0.6 parser diagnostics

This build keeps item extraction restricted to the explicitly opened Printable Order Summary. It recognises printable summary pages using URL/title/heading plus order identity, and examines printable document rows even when product names are not hyperlinks. When it cannot confidently extract a priced item, it leaves `products` empty and records `summaryDiagnostics` (page title, headings, candidate row samples) in the JSON so the parser can be adjusted against the actual Amazon layout. The summary success counters now use the same status value written by the capture loop.

The dashboard's item table is driven by `orders[].products`. An order with an empty products array will appear in monthly order totals but cannot produce item rows or category totals.
\n\nDashboard v0.9: Imported Items filters malformed heading/fee rows and can display product rows recovered from summaryDiagnostics.bodyStart when products[] is empty. This is a display-time fallback; the source JSON is not modified.\n

### v0.11 capture improvement

The extension now scrolls through the current Amazon Your Orders page before reading order cards, allowing lazy-loaded cards farther down page 1 to appear. It waits for the page height and candidate-card count to stabilize, returns to the top, then captures the printable summary for each detected order. It does not navigate to page 2 or click the pagination controls. The export includes `diagnostics.pageScan` so the scan can be checked against the order count shown by Amazon.


### v0.13 monthly spend chart

The dashboard includes a month-over-month bar chart built from order-level totals. It is independent of the selected period filter and counts each order once, preventing multi-item orders from inflating spend. The existing period selector continues to filter the headline metrics, category breakdown, and imported-items table.


## Pagination capture (v0.8.0)

The one-click extension capture now follows Amazon Your Orders' enabled Next pagination link and scans each available page (up to 100 pages). It lazy-loads each page, captures each unique order through Invoice > Printable Order Summary, ignores duplicate order IDs, and restores the original Your Orders URL when finished. The exported JSON includes per-page diagnostics and the total number of pages visited.


## v0.16 purchase analytics

- Category spend chart groups captured item line totals by the assigned category and follows the dashboard period filter.
- Top purchases combines repeat purchases by ASIN, ranks by total units purchased, and shows the top five overall plus the top five for the selected period.
- Top-purchase tables show total quantity, average paid price per unit where supported by captured data, and total captured line spend. Missing prices are not estimated and quantity is not multiplied by unit price to create spend.


## Product name
Buytrail — Every purchase leaves a trail. The dashboard is designed to expand from Amazon to other online shopping and delivery platforms over time.


## Swiggy Food Delivery import

Swiggy Food Delivery orders are imported using the local `swiggy_sync.py` script. The Amazon Chrome extension is Amazon-only; **you do not need to update the extension for Swiggy**.

### Set up the Swiggy session cookie

1. Open [Swiggy](https://www.swiggy.com/my-account) in Chrome and make sure you are logged in.
2. Open Chrome DevTools → **Application** → **Cookies** → `https://www.swiggy.com`.
3. Find the cookie whose **Name** is exactly `_session_tid`.
4. Copy the **Value** from that row. Do not use `sid`, the device ID, or another cookie.
5. In the same folder as `swiggy_sync.py`, create a file named `swiggy_cookie.txt` containing this single line:

   ```text
   _session_tid=PASTE_THE_COPIED_VALUE_HERE
   ```

   Keep the cookie private. It is a login credential: do not share it, commit it to Git, upload it, or paste it into chats. The cookie file should remain local and must not be added to the repository.

### Fetch and import orders

From Terminal, in the folder containing `swiggy_sync.py`, run:

```bash
python3 swiggy_sync.py --full
```

The script fetches the available Food Delivery order history and writes the normalized export to `swiggy/sw iggy_orders.json` (without the space: `swiggy/swiggy_orders.json`). It also maintains a local SQLite database and creates an item CSV in the same output folder.

Then open Buytrail → **Swiggy** → **Import Swiggy JSON**, and select `swiggy/swiggy_orders.json`.

For later updates, run `python3 swiggy_sync.py` to fetch new orders, then import the refreshed JSON into Buytrail. Use `--export-only` to regenerate the JSON/CSV from the local database without contacting Swiggy.

**Troubleshooting:** If Swiggy returns `Oops!! Something went wrong`, first check that you copied the value from the `_session_tid` cookie row (not `sid` or the device ID). If it still fails, the session may have expired or Swiggy may have changed its undocumented website endpoint; log in again and copy a fresh `_session_tid` value. Never send the cookie to anyone.

This importer uses an undocumented endpoint called by Swiggy's website. It is unofficial and may stop working if Swiggy changes its site or authentication.


## Household expense views

Before importing an Amazon or Swiggy JSON file, enter the person's name in the **Person for this import** field. Names are remembered locally in this browser to make future imports quicker. Use the **Person** filter to view Everyone or one person at a time. Ownership is stored on each imported order in browser local storage; it is not added to the source JSON or committed to the repository. Older orders without an owner appear as **Unassigned** until their export is imported again with a person's name.


## Blinkit order-history import (read-only)

Blinkit purchase history is imported with `blinkit_sync.py`. It uses a normal
Chrome window and your logged-in Blinkit account to read the order-history page
and its order-detail pages. It does not copy cookies, access cart/reorder/payment
actions, or place orders. Blinkit's website structure and endpoints are
unofficial and can change; the script reports unreadable or unreconciled orders
rather than silently treating them as complete.

### One-time setup

Requirements: Python 3 and Google Chrome.

```bash
python3 -m pip install playwright
python3 -m playwright install chromium
```

### Fetch the last 12 months

From Terminal, in the repository folder:

```bash
python3 blinkit_sync.py
```

Chrome opens with a separate local Buytrail browser profile. Log in to Blinkit
in that window if prompted, then let the scan finish. The first run may take a
few minutes because the script opens each order detail to verify item prices
and bill totals.

To fetch only the last six months:

```bash
python3 blinkit_sync.py --months 6
```

The script stores a local SQLite database and exports
`blinkit/blinkit_orders.json` and `blinkit/blinkit_items.csv`. Re-running the
script refreshes the selected date window. The export retains order status;
cancelled/refunded orders should not be included in spending totals.

The browser profile, database and exports are private local data. They are
ignored by Git and must never be committed or shared. Do not paste session
cookies or OTPs into chats.

**Important:** This is a first read-only extraction step. Validate the first
export against several Blinkit order details and the account's displayed order
count before relying on analytics. The dashboard import and 6/12-month trend
view will be wired in after this extraction is validated.
