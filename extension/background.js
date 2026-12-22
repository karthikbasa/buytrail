importScripts('firstclub.js');

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));


function navigateAndWait(tabId, url, timeoutMs = 20000) {
  return new Promise(async (resolve, reject) => {
    let settled = false;
    const finish = (err, tab) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(listener);
      err ? reject(err) : resolve(tab);
    };
    const listener = (updatedId, info, tab) => {
      if (updatedId === tabId && info.status === 'complete') finish(null, tab);
    };
    const timer = setTimeout(() => finish(new Error('Amazon page took too long to load. Try again.')), timeoutMs);
    chrome.tabs.onUpdated.addListener(listener);
    try {
      await chrome.tabs.update(tabId, { url });
      const current = await chrome.tabs.get(tabId);
      if (current.status === 'complete') finish(null, current);
    } catch (error) { finish(error); }
  });
}

function waitForTab(tabId, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(listener);
      reject(new Error('Amazon page took too long to load. Try again.'));
    }, timeoutMs);
    function listener(updatedId, info, tab) {
      if (updatedId === tabId && info.status === 'complete') {
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(listener);
        resolve(tab);
      }
    }
    chrome.tabs.onUpdated.addListener(listener);
  });
}

async function setProgress(progress) {
  await chrome.storage.local.set({ amazonCaptureProgress: progress });
}

async function downloadJson(payload) {
  const json = JSON.stringify(payload, null, 2);
  const dataUrl = 'data:application/json;charset=utf-8;base64,' + btoa(unescape(encodeURIComponent(json)));
  await chrome.downloads.download({
    url: dataUrl,
    filename: `amazon-orders-${new Date().toISOString().slice(0, 10)}.json`,
    saveAs: true
  });
}

async function scanCurrentOrdersPage(tabId, pageNumber) {
  const [scanResult] = await chrome.scripting.executeScript({
    target: { tabId },
    func: async () => {
      const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
      const cardCount = () => document.querySelectorAll('.order-card, .a-box-group.order, [data-order-id]').length;
      let previousHeight = 0, previousCount = 0, stableRounds = 0, steps = 0;
      const maxSteps = 100;
      while (steps < maxSteps) {
        const height = Math.max(document.body.scrollHeight, document.documentElement.scrollHeight);
        const count = cardCount();
        if (height === previousHeight && count === previousCount) stableRounds++;
        else stableRounds = 0;
        previousHeight = height; previousCount = count;
        const atBottom = window.scrollY + window.innerHeight >= height - 8;
        if (atBottom && stableRounds >= 3) break;
        window.scrollBy(0, Math.max(500, Math.floor(window.innerHeight * 0.8)));
        await sleep(450); steps++;
      }
      await sleep(900);
      const finalHeight = Math.max(document.body.scrollHeight, document.documentElement.scrollHeight);
      const finalCount = cardCount();
      const reachedBottom = window.scrollY + window.innerHeight >= finalHeight - 8;
      window.scrollTo(0, 0); await sleep(350);
      const candidates = [
        document.querySelector("a[rel='next']"),
        document.querySelector('.a-pagination li.a-last:not(.a-disabled) a'),
        document.querySelector('.a-pagination .a-last a'),
        document.querySelector("a[aria-label*='Next page']"),
        document.querySelector("a[aria-label*='Next']")
      ].filter(Boolean);
      const next = candidates.find(a => a.href && !a.closest('.a-disabled') && !a.parentElement?.classList.contains('a-disabled'));
      const nextUrl = next?.href && /^https:\/\/www\.amazon\.in\//i.test(next.href) ? next.href : null;
      return { scrollSteps: steps, reachedBottom, documentHeight: finalHeight, candidateCardCount: finalCount, maxStepsReached: steps >= maxSteps, nextUrl };
    }
  });
  return scanResult?.result || {};
}

async function captureOrdersOnPage(tabId, pageUrl, pageNumber, allOrders, seenOrderIds, pageDiagnostics) {
  await setProgress({ running: true, message: `Scanning page ${pageNumber}…`, completed: allOrders.length, total: 0 });
  const pageScan = await scanCurrentOrdersPage(tabId, pageNumber);
  const [listResult] = await chrome.scripting.executeScript({ target: { tabId }, func: readOrderList });
  const list = listResult?.result;
  if (!list?.orders?.length) {
    pageDiagnostics.push({ pageNumber, url: pageUrl, pageScan, diagnostics: list?.diagnostics || null, ordersFound: 0 });
    return pageScan.nextUrl;
  }

  const pageOrders = list.orders.filter(o => !seenOrderIds.has(o.orderId));
  pageOrders.forEach(o => seenOrderIds.add(o.orderId));
  pageDiagnostics.push({ pageNumber, url: pageUrl, pageScan, diagnostics: list.diagnostics, ordersFound: pageOrders.length });
  allOrders.push(...pageOrders.map(o => ({ ...o, products: [] })));
  await setProgress({ running: true, message: `Page ${pageNumber}: found ${pageOrders.length} new orders. Reading printable summaries…`, completed: allOrders.length - pageOrders.length, total: allOrders.length });

  for (let i = 0; i < pageOrders.length; i++) {
    const order = allOrders.find(o => o.orderId === pageOrders[i].orderId);
    const overallIndex = allOrders.indexOf(order) + 1;
    if (!order.summaryUrl) {
      order.summaryCaptureStatus = 'summary_link_not_found';
      await setProgress({ running: true, message: `Skipping order ${overallIndex}/${allOrders.length}: summary link unavailable`, completed: overallIndex, total: allOrders.length });
      continue;
    }
    await navigateAndWait(tabId, order.summaryUrl);
    await sleep(900);
    const [printableResult] = await chrome.scripting.executeScript({ target: { tabId }, func: openPrintableOrderSummary });
    const printable = printableResult?.result;
    if (!printable?.url) {
      order.products = [];
      order.summaryCaptureStatus = printable?.reason || 'printable_summary_option_not_found';
      await setProgress({ running: true, message: `Printable summary unavailable for order ${overallIndex}/${allOrders.length}`, completed: overallIndex, total: allOrders.length });
      continue;
    }
    if (printable.url !== (await chrome.tabs.get(tabId)).url) await navigateAndWait(tabId, printable.url);
    else await sleep(1000);
    const [summaryResult] = await chrome.scripting.executeScript({ target: { tabId }, func: readPrintableOrderSummary });
    const summary = summaryResult?.result;
    if (summary?.isPrintableSummary && summary.products?.length && (!summary.orderId || summary.orderId === order.orderId)) {
      order.products = summary.products;
      order.summaryCaptureStatus = 'captured_printable_order_summary';
      order.summaryDiagnostics = summary.diagnostics || null;
      order.summaryUrl = summary.url;
      if (summary.orderTotal != null) order.orderTotal = summary.orderTotal;
      if (summary.orderDateText) order.orderDateText = summary.orderDateText;
    } else {
      order.products = [];
      order.summaryCaptureStatus = summary?.orderId && summary.orderId !== order.orderId ? 'order_id_mismatch' : 'printable_summary_items_not_detected';
      order.summaryDiagnostics = summary?.diagnostics || null;
    }
    await setProgress({ running: true, message: `Captured ${overallIndex}/${allOrders.length} orders (page ${pageNumber})`, completed: overallIndex, total: allOrders.length });
    await sleep(900);
  }
  return pageScan.nextUrl;
}

async function runCapture(tabId) {
  const tab = await chrome.tabs.get(tabId);
  if (!tab.url?.startsWith('https://www.amazon.in/')) throw new Error('Open Amazon.in Your Orders first.');
  const originalUrl = tab.url;
  const orders = [], seenOrderIds = new Set(), pageDiagnostics = [], visitedPageUrls = new Set();
  const maxPages = 100;
  let pageUrl = originalUrl, pageNumber = 1;
  try {
    while (pageUrl && pageNumber <= maxPages && !visitedPageUrls.has(pageUrl)) {
      visitedPageUrls.add(pageUrl);
      if ((await chrome.tabs.get(tabId)).url !== pageUrl) await navigateAndWait(tabId, pageUrl);
      const nextUrl = await captureOrdersOnPage(tabId, pageUrl, pageNumber, orders, seenOrderIds, pageDiagnostics);
      if (!nextUrl || visitedPageUrls.has(nextUrl)) break;
      pageUrl = nextUrl;
      pageNumber++;
      await navigateAndWait(tabId, pageUrl);
    }
  } finally {
    await navigateAndWait(tabId, originalUrl).catch(() => {});
  }

  const payload = {
    schemaVersion: 3, source: 'amazon.in', capturedAt: new Date().toISOString(), pageUrl: originalUrl, orders,
    diagnostics: {
      captureScope: 'all_available_pages',
      pagesVisited: pageDiagnostics.length,
      pageDiagnostics,
      summaryOrdersCaptured: orders.filter(o => o.summaryCaptureStatus === 'captured_printable_order_summary').length,
      summaryOrdersSkipped: orders.filter(o => o.summaryCaptureStatus !== 'captured_printable_order_summary').length,
      itemCount: orders.reduce((sum, o) => sum + o.products.length, 0),
      duplicateOrderIdsIgnored: Math.max(0, pageDiagnostics.reduce((sum, p) => sum + (p.diagnostics?.matchedOrders || 0), 0) - orders.length),
      maxPagesReached: pageDiagnostics.length >= maxPages,
      note: 'One-click capture scans every available Amazon Your Orders page using the explicit Next pagination link. Each page is scrolled to load lazy order cards; each unique order is opened through Invoice > Printable Order Summary. Duplicate order IDs are ignored. The original Your Orders URL is restored at the end. No credentials are collected and no data is uploaded.'
    }
  };
  await downloadJson(payload);
  await setProgress({ running: false, done: true, message: `Finished: ${orders.length} orders across ${pageDiagnostics.length} pages. JSON downloaded.`, completed: orders.length, total: orders.length });
}

async function openPrintableOrderSummary() {
  const clean = s => (s || '').replace(/\s+/g, ' ').trim();
  const exact = el => clean(el.innerText || el.textContent).toLowerCase() === 'printable order summary';
  const invoiceControls = [...document.querySelectorAll('button, a, [role="button"], [aria-haspopup="true"]')]
    .filter(el => /invoice/i.test(clean(el.innerText || el.getAttribute('aria-label'))));
  if (!invoiceControls.length) return { url: null, reason: 'invoice_dropdown_not_found' };
  invoiceControls[0].click();
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const options = [...document.querySelectorAll('a, button, [role="menuitem"], [role="option"], li')].filter(exact);
    if (options.length) {
      const option = options.find(el => el.matches('a[href]')) || options[0];
      const href = option.href || option.closest('a[href]')?.href || option.querySelector('a[href]')?.href;
      if (href && /^https:\/\/www\.amazon\.in\//i.test(href)) return { url: href };
      option.click();
      await new Promise(resolve => setTimeout(resolve, 1200));
      return { url: location.href };
    }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  return { url: null, reason: 'printable_summary_option_not_found' };
}

function readPrintableOrderSummary() {
  const clean = s => (s || '').replace(/\s+/g, ' ').trim();
  const moneyMatches = value => [...clean(value).matchAll(/(?:₹|Rs\.?\s*)([\d,]+(?:\.\d{1,2})?)/gi)].map(m => Number(m[1].replace(/,/g, '')));
  const money = value => moneyMatches(value)[0] ?? null;
  const pageText = clean(document.body?.innerText);
  const titleText = clean(document.title);
  const headingText = [...document.querySelectorAll('h1,h2,h3,[role="heading"]')].map(el => clean(el.innerText || el.textContent)).join(' ');
  const urlText = location.href;
  // Amazon may render the printable summary as a dedicated page whose heading varies by locale/layout.
  // The explicit menu selection is performed by the background workflow; here we validate using
  // page identity and order-specific content rather than requiring one exact heading string.
  const isPrintableSummary = /printable[-_ ]?order[-_ ]?summary|printableOrderSummary/i.test(urlText + ' ' + titleText + ' ' + headingText)
    || (/order summary/i.test(titleText + ' ' + headingText) && /\b\d{3}-\d{7}-\d{7}\b/.test(pageText));
  const orderId = (pageText.match(/(?:Order\s*(?:number|#|ID)|Order\s*ID)\s*[:：]?\s*(\d{3}-\d{7}-\d{7})/i) || pageText.match(/\b(\d{3}-\d{7}-\d{7})\b/) || [])[1] || '';
  const date = (pageText.match(/(?:Order\s*placed|Order\s*date)\s*[:：]?\s*([A-Za-z]{3,9}\s+\d{1,2},?\s+\d{4}|\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4})/i) || [])[1] || '';
  if (!isPrintableSummary) return { isPrintableSummary: false, products: [], orderId, url: urlText, diagnostics: { title: titleText, headingText, bodyStart: pageText.slice(0, 900) } };

  const main = document.querySelector('main, #a-page main, #printable-order-summary, .printable-order-summary, #orderDetails, [role="main"]') || document.body;
  const excluded = el => !!el.closest('nav, header, footer, aside, [id*="recommend"], [class*="recommend"], [id*="buy-again"], [class*="buy-again"], [class*="sponsored"]');
  // Printable summaries can use plain table rows or text blocks, not product hyperlinks.
  // Choose the smallest useful row-like element containing a plausible product description and price.
  const rowCandidates = [...main.querySelectorAll('tr, [role="row"], li, .a-row, [class*="item"], [class*="product"], p, div')]
    .filter(el => !excluded(el) && !el.children.length === false)
    .map(el => ({ el, text: clean(el.innerText || el.textContent) }))
    .filter(x => x.text.length >= 8 && x.text.length <= 1200 && moneyMatches(x.text).length > 0);
  const candidates = rowCandidates.filter(({el,text}) => {
    const parent = el.parentElement;
    if (!parent) return true;
    const parentText = clean(parent.innerText || parent.textContent);
    // Prefer the child row over its wrapper when the wrapper simply repeats the same price and text.
    return !(parentText.length <= 1200 && parentText.length > text.length && moneyMatches(parentText).length >= moneyMatches(text).length && parent.querySelectorAll('tr, [role="row"], li, .a-row, [class*="item"], [class*="product"], p, div').length > 1);
  });

  const products = [];
  const seen = new Set();
  const reject = /^(?:subtotal|order total|grand total|shipping|delivery|discount|promotion|tax|invoice|printable order summary|payment|billing|shipping address|sold by|order placed|order number|total savings)/i;

  // Amazon.in's current Order Details / printable view can render product
  // information as plain text blocks rather than table rows or product links.
  // Use the seller line as a boundary: product title precedes "Sold by:",
  // and the item's price follows it. Never treat order-level totals as items.
  const lines = (main.innerText || document.body.innerText || '')
    .split(/\\r?\\n/)
    .map(clean)
    .filter(Boolean);
  const sellerIndexes = lines.reduce((all, line, index) => {
    if (/^Sold by\\s*:/i.test(line)) all.push(index);
    return all;
  }, []);
  for (const sellerIndex of sellerIndexes) {
    const sellerLine = lines[sellerIndex];
    let titleParts = [];
    for (let j = sellerIndex - 1; j >= 0; j--) {
      const line = lines[j];
      if (/^(?:Delivered|Shipped|Return window|Order Summary|Item\\(s\\) Subtotal:|Shipping:|Marketplace Fee:|Total:|Grand Total:)/i.test(line)) break;
      if (/^(?:Sold by|Qty|Quantity)/i.test(line) || /^(?:₹|Rs\\.?\\s*)[\\d,]+(?:\\.\\d{1,2})?$/.test(line)) continue;
      titleParts.unshift(line);
      if (titleParts.join(' ').length > 320) break;
    }
    const title = clean(titleParts.join(' '));
    if (title.length < 5 || reject.test(title)) continue;
    const following = lines.slice(sellerIndex + 1, sellerIndex + 7);
    const prices = following.flatMap(line => [...line.matchAll(/(?:₹|Rs\\.?\\s*)([\\d,]+(?:\\.\\d{1,2})?)/gi)]
      .map(match => Number(match[1].replace(/,/g, ''))));
    if (!prices.length) continue;
    const quantityMatch = [...lines.slice(Math.max(0, sellerIndex - 5), sellerIndex + 2).join(' ').matchAll(/(?:Qty|Quantity)\\s*[:：]?\\s*(\\d+)/ig)].at(-1);
    const quantity = Math.max(1, Number(quantityMatch?.[1] || 1));
    const lineTotal = prices[prices.length - 1];
    const unitPrice = prices.length > 1 ? prices[0] : Number((lineTotal / quantity).toFixed(2));
    const key = title.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    products.push({ itemId: key, asin: null, title, url: null, quantity, unitPrice, lineTotal, category: 'Other', priceStatus: 'captured_from_printable_order_summary_text', needsReview: false });
  }
  for (const {el,rowText} of candidates.map(x => ({el:x.el,rowText:x.text}))) {
    const text = rowText;
    if (reject.test(text) || /recommended for you|customers who bought|buy it again|sponsored/i.test(text)) continue;
    const link = el.querySelector?.('a[href*="/dp/"], a[href*="/gp/product/"]');
    const asin = el.querySelector?.('[data-asin]')?.getAttribute('data-asin') || (link?.href || '').match(/\/(?:dp|gp\/product)\/([A-Z0-9]{10})/i)?.[1] || '';
    const titleNode = el.querySelector?.('[class*="product-title"], .a-link-normal, [class*="item-title"]');
    let title = clean(titleNode?.innerText || link?.innerText || '');
    if (!title) {
      // In printable tables the description is commonly the longest non-price cell.
      const cells = [...(el.querySelectorAll?.('td, th') || [])].map(c => clean(c.innerText)).filter(t => t && !moneyMatches(t).length && !/^\d+$/.test(t));
      title = cells.sort((a,b) => b.length-a.length)[0] || '';
    }
    if (!title) {
      title = text.replace(/(?:₹|Rs\.?\s*)[\d,]+(?:\.\d{1,2})?/gi, ' ').replace(/\b(?:qty|quantity)\s*[:：]?\s*\d+\b/ig, ' ').trim();
    }
    title = clean(title);
    if (title.length < 5 || title.length > 300 || reject.test(title)) continue;
    const amounts = moneyMatches(text);
    if (!amounts.length) continue;
    const qtyMatch = text.match(/(?:Qty|Quantity)\s*[:：]?\s*(\d+)/i);
    const quantity = Math.max(1, Number(qtyMatch?.[1] || 1));
    const lineTotal = amounts[amounts.length - 1];
    const unitPrice = amounts.length > 1 ? amounts[0] : Number((lineTotal / quantity).toFixed(2));
    const key = (asin || title.toLowerCase()).replace(/\s+/g,' ');
    if (seen.has(key)) continue;
    seen.add(key);
    products.push({ itemId: asin || key, asin: asin || null, title, url: link?.href || null, quantity, unitPrice, lineTotal, category: 'Other', priceStatus: 'captured_from_printable_order_summary', needsReview: false });
  }
  const orderTotalMatch = pageText.match(/(?:Order\s*total|Grand\s*total)\s*[:：]?\s*(₹\s*[\d,]+\.\d{2})/i);
  return {
    isPrintableSummary, orderId, orderDateText: date, orderTotal: money(orderTotalMatch?.[1] || ''), products, url: urlText,
    diagnostics: { title: titleText, headingText, candidateRows: candidates.length, matchedProducts: products.length, candidateExamples: candidates.slice(0,8).map(x => x.text.slice(0,240)), bodyStart: pageText.slice(0,700) }
  };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === 'START_AMAZON_CAPTURE') {
    runCapture(message.tabId).catch(async error => {
      await setProgress({ running: false, error: error.message || 'Capture failed.', message: error.message || 'Capture failed.' });
    });
    sendResponse({ started: true });
  }
  return true;
});

function readOrderList() {
  const clean = s => (s || '').replace(/\s+/g, ' ').trim();
  const money = value => {
    const m = clean(value).match(/(?:₹|Rs\.?\s*)([\d,]+(?:\.\d{1,2})?)/i);
    return m ? Number(m[1].replace(/,/g, '')) : null;
  };
  const orderIdPattern = /\b\d{3}-\d{7}-\d{7}\b/;
  // Deliberately avoid generic `.order` and arbitrary product links across the page:
  // those can match recommendation/Buy Again modules.
  const candidates = [...document.querySelectorAll('.order-card, .a-box-group.order, [data-order-id]')];
  const cards = [...new Set(candidates)].filter(card => {
    const t = clean(card.innerText);
    const hasOrderId = orderIdPattern.test(t) || orderIdPattern.test(card.getAttribute('data-order-id') || '');
    const hasOrderHeader = /Order\s+(?:placed|date|total)|Order\s+number/i.test(t);
    const isRecommendation = card.closest('[data-testid*="recommend"], [class*="recommend"], [class*="buy-again"], [id*="buy-again"]');
    return hasOrderId && hasOrderHeader && !isRecommendation;
  });

  // Keep only the outermost matching order card for each physical order widget.
  const outerCards = cards.filter(card => !cards.some(other => other !== card && other.contains(card)));
  const seen = new Set();
  const orders = outerCards.map(card => {
    const fullText = clean(card.innerText);
    const orderId = card.getAttribute('data-order-id') || (fullText.match(orderIdPattern) || [])[0] || '';
    if (!orderId || seen.has(orderId)) return null;
    seen.add(orderId);

    const links = [...card.querySelectorAll('a[href]')];
    const summaryLink = links.find(a => /order-details|summary|orderID=/i.test(a.href) && /view order details|order details|order summary/i.test(clean(a.innerText) + ' ' + clean(a.getAttribute('aria-label'))));
    const date = (fullText.match(/(?:Order placed|Ordered on)\s*[:：]?\s*([A-Za-z]{3,9}\s+\d{1,2},?\s+\d{4}|\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4})/i) || [])[1] || '';
    const totalMatch = fullText.match(/(?:Order\s+)?Total\s*[:：]?\s*(₹\s*[\d,]+(?:\.\d{1,2})?)/i);

    // Only product-title links inside this verified order card are eligible.
    // Do not scan document-wide product links or recommendation modules.
    const itemLinks = [...card.querySelectorAll('.yohtmlc-product-title, a[href*="/dp/"], a[href*="/gp/product/"]')]
      .filter(a => a.matches('a') && /\/(?:dp|gp\/product)\//i.test(a.href));
    const itemMap = new Map();
    for (const a of itemLinks) {
      const title = clean(a.innerText || a.textContent);
      if (!title || title.length < 5) continue;
      const asin = (a.href.match(/\/(?:dp|gp\/product)\/([A-Z0-9]{10})/i) || [])[1] || '';
      const key = asin || a.href;
      if (!itemMap.has(key)) itemMap.set(key, {
        itemId: key, asin: asin || null, title, url: a.href, quantity: 1,
        unitPrice: null, lineTotal: null, category: 'Other',
        priceStatus: 'awaiting_order_summary', needsReview: true
      });
    }
    const products = [...itemMap.values()];
    return {
      orderId,
      orderDateText: date,
      orderTotal: money(totalMatch?.[1]),
      statusText: fullText.slice(0, 220),
      summaryUrl: summaryLink?.href || null,
      products,
      needsReview: true
    };
  }).filter(Boolean);

  return {
    orders,
    diagnostics: {
      title: document.title,
      url: location.href,
      candidateContainers: candidates.length,
      verifiedOrderCards: outerCards.length,
      matchedOrders: orders.length,
      itemCount: orders.reduce((sum, order) => sum + order.products.length, 0),
      ignoredCandidateContainers: Math.max(0, candidates.length - outerCards.length),
      note: 'Capture is restricted to verified Amazon order-card containers. Generic page-wide product links and recommendation/Buy Again modules are excluded.'
    }
  };
}

function readOrderSummary() {
  const clean = s => (s || '').replace(/\s+/g, ' ').trim();
  const money = value => {
    const m = clean(value).match(/(?:₹|Rs\.?\s*)([\d,]+(?:\.\d{1,2})?)/i);
    return m ? Number(m[1].replace(/,/g, '')) : null;
  };
  const body = clean(document.body.innerText);
  const orderId = (body.match(/Order number\s+(\d{3}-\d{7}-\d{7})/i) || body.match(/Order Number:\s*(\d{3}-\d{7}-\d{7})/i) || [])[1] || '';
  const date = (body.match(/Order placed\s+([A-Za-z]+\s+\d{1,2},?\s+\d{4}|\d{1,2}\s+[A-Za-z]+\s+\d{4})/i) || [])[1] || '';
  const candidates = [...document.querySelectorAll('a[href*="/dp/"], a[href*="/gp/product/"], [data-asin]')];
  const products = [];
  const seen = new Set();
  for (const node of candidates) {
    const asin = node.getAttribute('data-asin') || (node.href || '').match(/\/(?:dp|gp\/product)\/([A-Z0-9]{10})/i)?.[1] || '';
    const titleNode = node.matches('a') ? node : node.querySelector('a[href*="/dp/"], a[href*="/gp/product/"]');
    const title = clean(titleNode?.innerText || node.getAttribute('data-title') || node.innerText);
    if (!title || title.length < 8) continue;
    const key = asin || title.toLowerCase();
    if (seen.has(key)) continue;
    let scope = node.closest('li') || node.parentElement;
    // Find the nearest compact ancestor containing this product and a price,
    // but not another product link (prevents assigning the same price to siblings).
    for (let i = 0; i < 7 && scope && scope.parentElement; i++) {
      const productLinks = scope.querySelectorAll('a[href*="/dp/"], a[href*="/gp/product/"], [data-asin]');
      if (/₹\s*[\d,]+\.\d{2}/.test(clean(scope.innerText)) && productLinks.length <= 1 && clean(scope.innerText).length < 1800) break;
      scope = scope.parentElement;
    }
    const blockText = clean(scope?.innerText || node.parentElement?.innerText || '');
    const priceMatches = [...blockText.matchAll(/₹\s*([\d,]+\.\d{2})/g)].map(m => Number(m[1].replace(/,/g, '')));
    const price = priceMatches.length ? priceMatches[priceMatches.length - 1] : null;
    const seller = (blockText.match(/Sold by\s*:?\s*(.+?)(?:\s+₹|$)/i) || [])[1] || '';
    const quantity = Number((blockText.match(/(?:Qty|Quantity)\s*:?\s*(\d+)/i) || [])[1] || 1);
    if (price == null) continue;
    seen.add(key);
    products.push({ itemId: asin || key, asin: asin || null, title, url: titleNode?.href || node.href || null, seller: clean(seller), quantity, unitPrice: quantity > 0 ? Number((price / quantity).toFixed(2)) : price, lineTotal: price, category: 'Other', priceStatus: 'captured_from_order_summary', needsReview: false });
  }
  const orderTotal = money((body.match(/(?:Order total|Grand total)\s*(₹\s*[\d,]+\.\d{2})/i) || [])[1]);
  return { orderId, orderDateText: date, orderTotal, products, url: location.href };
}


// -----------------------------------------------------------------------------
// FirstClub UI-only capture. Amazon's existing capture path above is unchanged.
// -----------------------------------------------------------------------------
async function setFirstClubProgress(progress) {
  await chrome.storage.local.set({ firstclubCaptureProgress: progress });
}

async function waitForFirstClubView(tabId, target, timeoutMs = 14000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const [result] = await chrome.scripting.executeScript({
        target: { tabId },
        func: (wanted) => {
          const body = document.body?.innerText || '';
          const top = body.slice(0, 700);
          if (wanted === 'detail') {
            return /order\s+details/i.test(top) && /order\s*#\s*[A-Z0-9-]+/i.test(body);
          }
          return /order\s+history/i.test(top) && !/order\s+details/i.test(top);
        },
        args: [target]
      });
      if (result?.result) return true;
    } catch (_) {
      // A full-page transition may temporarily make the document unavailable.
    }
    await sleep(350);
  }
  throw new Error('FirstClub did not show the expected ' + target + ' page. Check that the order page is fully loaded.');
}

async function getFirstClubPageState(tabId) {
  try {
    const [result] = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        const body = document.body?.innerText || '';
        const top = body.slice(0, 700);
        return {
          isHistory: /order\s+history/i.test(top) && !/order\s+details/i.test(top),
          isDetail: /order\s+details/i.test(top) && /order\s*#\s*[A-Z0-9-]+/i.test(body),
          url: location.href
        };
      }
    });
    return result?.result || { isHistory: false, isDetail: false };
  } catch (_) {
    return { isHistory: false, isDetail: false };
  }
}

async function returnToFirstClubHistory(tabId, historyUrl) {
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      func: () => { history.back(); }
    });
    await waitForFirstClubView(tabId, 'history', 9000);
    return;
  } catch (_) {
    // If the app did not retain a usable history entry, reload its original
    // Order History URL; the next scan will rehydrate the infinite list.
  }
  await navigateAndWait(tabId, historyUrl, 25000);
  await waitForFirstClubView(tabId, 'history', 12000);
}

async function downloadFirstClubJson(payload) {
  const json = JSON.stringify(payload, null, 2);
  const dataUrl = 'data:application/json;charset=utf-8;base64,' + btoa(unescape(encodeURIComponent(json)));
  await chrome.downloads.download({
    url: dataUrl,
    filename: 'firstclub-orders-' + new Date().toISOString().slice(0, 10) + '.json',
    saveAs: true
  });
}

async function runFirstClubCapture(tabId) {
  const tab = await chrome.tabs.get(tabId);
  if (!tab.url || !/firstclub/i.test(tab.url)) {
    throw new Error('Open FirstClub Order History in the active tab first.');
  }

  const historyUrl = tab.url;
  const orders = [];
  const seenSignatures = new Set();
  const seenOrderIds = new Set();
  const diagnostics = {
    captureScope: 'all_visible_order_history_loaded_by_infinite_scroll',
    historyUrl,
    initialScan: null,
    orderAttempts: [],
    note: 'Rendered UI only. No API requests, invoice downloads, cookies, or authentication data are used.'
  };

  try {
    await setFirstClubProgress({
      running: true,
      message: 'Scanning FirstClub Order History and loading older orders…',
      completed: 0,
      total: 0
    });
    await waitForFirstClubView(tabId, 'history', 12000);
    const [scanResult] = await chrome.scripting.executeScript({
      target: { tabId },
      func: scanFirstClubOrdersInPage
    });
    const initialScan = scanResult?.result;
    diagnostics.initialScan = initialScan?.diagnostics || null;
    const cards = initialScan?.orders || [];
    if (!cards.length) {
      throw new Error('I could not identify FirstClub order cards on this page. The extension has saved diagnostics; please share the capture error.');
    }

    await setFirstClubProgress({
      running: true,
      message: 'Found ' + cards.length + ' order cards. Opening each order detail…',
      completed: 0,
      total: cards.length
    });

    for (let index = 0; index < cards.length; index++) {
      const card = cards[index];
      if (seenSignatures.has(card.signature)) continue;
      seenSignatures.add(card.signature);

      await setFirstClubProgress({
        running: true,
        message: 'Reading FirstClub order ' + (index + 1) + ' of ' + cards.length + '…',
        completed: index,
        total: cards.length
      });

      let opened = null;
      try {
        let [openResult] = await chrome.scripting.executeScript({
          target: { tabId },
          func: openFirstClubOrderCardInPage,
          args: [card.signature]
        });
        opened = openResult?.result || null;

        // If the browser restored a partially hydrated history view, scroll it
        // to the bottom once more and retry the exact card signature.
        if (opened?.reason === 'order_card_not_found_after_scroll') {
          await chrome.scripting.executeScript({ target: { tabId }, func: scanFirstClubOrdersInPage });
          [openResult] = await chrome.scripting.executeScript({
            target: { tabId },
            func: openFirstClubOrderCardInPage,
            args: [card.signature]
          });
          opened = openResult?.result || null;
        }

        if (opened?.detailUrl) {
          await navigateAndWait(tabId, opened.detailUrl, 25000);
        } else if (!opened?.opened) {
          diagnostics.orderAttempts.push({
            signature: card.signature,
            outcome: opened?.reason || 'could_not_open_order_card'
          });
          continue;
        }

        await waitForFirstClubView(tabId, 'detail', 14000);
        const [detailResult] = await chrome.scripting.executeScript({
          target: { tabId },
          func: readFirstClubOrderDetailsInPage
        });
        const detail = detailResult?.result;

        if (!detail?.isDetailPage) {
          diagnostics.orderAttempts.push({
            signature: card.signature,
            outcome: 'order_details_not_detected',
            diagnostics: detail?.diagnostics || null
          });
        } else if (detail.orderId && seenOrderIds.has(detail.orderId)) {
          diagnostics.orderAttempts.push({
            signature: card.signature,
            orderId: detail.orderId,
            outcome: 'duplicate_order_id_ignored'
          });
        } else {
          if (detail.orderId) seenOrderIds.add(detail.orderId);
          const order = {
            orderId: detail.orderId || null,
            orderDateText: detail.orderDateText || card.dateText || '',
            orderTotal: detail.orderTotal ?? card.orderTotal,
            statusText: detail.statusText || card.statusText || '',
            itemCount: detail.itemCount ?? card.itemCount,
            itemsTotal: detail.itemsTotal,
            deliveryFee: detail.deliveryFee,
            handlingFee: detail.handlingFee,
            savings: detail.savings,
            products: detail.products || [],
            rawText: detail.rawText || card.rawText,
            detailUrl: detail.url || null,
            captureStatus: detail.orderId ? 'captured' : 'missing_order_id',
            needsReview: !detail.orderId || !detail.products?.length,
            diagnostics: detail.diagnostics || null
          };
          const capturedProducts = (detail.products || []).map(product => ({ ...product }));
          const capturedQuantity = capturedProducts.reduce((sum, product) => sum + Math.max(1, Number(product.quantity) || 1), 0);
          const itemCountMismatch = detail.itemCount != null && capturedQuantity !== Number(detail.itemCount);
          if (itemCountMismatch) {
            capturedProducts.forEach(product => { product.needsReview = true; });
          }
          order.products = capturedProducts;
          order.needsReview = !detail.orderId || !capturedProducts.length || itemCountMismatch;
          orders.push(order);
          diagnostics.orderAttempts.push({
            signature: card.signature,
            orderId: order.orderId,
            productsCaptured: order.products.length,
            outcome: order.captureStatus
          });
        }
      } catch (error) {
        diagnostics.orderAttempts.push({
          signature: card.signature,
          outcome: 'capture_error',
          error: error?.message || String(error)
        });
      }

      const state = await getFirstClubPageState(tabId);
      if (!state.isHistory) {
        await returnToFirstClubHistory(tabId, historyUrl);
      }
      await sleep(350);
      await setFirstClubProgress({
        running: true,
        message: 'Captured ' + orders.length + ' of ' + cards.length + ' FirstClub orders…',
        completed: index + 1,
        total: cards.length
      });
    }
  } finally {
    const state = await getFirstClubPageState(tabId);
    if (!state.isHistory) {
      await navigateAndWait(tabId, historyUrl, 25000).catch(() => {});
    }
  }

  const payload = {
    schemaVersion: 3,
    source: 'firstclub',
    capturedAt: new Date().toISOString(),
    pageUrl: historyUrl,
    orders,
    diagnostics: {
      ...diagnostics,
      ordersFound: diagnostics.initialScan?.matchedOrderCards || 0,
      ordersCaptured: orders.length,
      ordersWithProducts: orders.filter(order => order.products.length > 0).length,
      totalProducts: orders.reduce((sum, order) => sum + order.products.length, 0),
      ordersNeedingReview: orders.filter(order => order.needsReview).length
    }
  };

  await downloadFirstClubJson(payload);
  await setFirstClubProgress({
    running: false,
    done: true,
    message: 'Finished: captured ' + orders.length + ' FirstClub orders.',
    completed: orders.length,
    total: diagnostics.initialScan?.matchedOrderCards || orders.length
  });
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === 'START_FIRSTCLUB_CAPTURE') {
    runFirstClubCapture(message.tabId).catch(async error => {
      await setFirstClubProgress({
        running: false,
        error: error?.message || 'FirstClub capture failed.',
        message: error?.message || 'FirstClub capture failed.'
      });
    });
    sendResponse({ started: true });
  }
  return true;
});
