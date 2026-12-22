// FirstClub UI-only order capture helpers.
// These functions are injected into the active FirstClub tab by background.js.
// No API calls, invoice downloads, cookies, or authentication data are accessed.

async function scanFirstClubOrdersInPage() {
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const clean = value => (value || '').replace(/\s+/g, ' ').trim();
  const datePattern = /\b(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|Mon|Tue|Wed|Thu|Fri|Sat|Sun),?\s+\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4},?\s+\d{1,2}:\d{2}\s*[AP]M\b/i;
  const looksLikeCard = element => {
    if (!element?.getClientRects?.().length) return false;
    const text = clean(element?.innerText);
    return text.length > 20 && text.length < 1800 &&
      /bill\s+total\s*:\s*₹/i.test(text) &&
      /\b\d+\s+items?\b/i.test(text) &&
      /\b(?:delivered|cancelled|refunded|returned|placed|processing)\b/i.test(text) &&
      datePattern.test(text);
  };

  // Prefer the document scroller when it owns the page height; otherwise use
  // the largest visible inner vertical scroller (some storefront layouts use one).
  const documentScroller = document.scrollingElement || document.documentElement;
  const innerScroller = [...document.querySelectorAll('*')]
    .filter(element => {
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return /(auto|scroll)/i.test(style.overflowY) &&
        element.scrollHeight > element.clientHeight + 140 &&
        element.clientHeight > Math.max(220, window.innerHeight * 0.45) &&
        rect.width > window.innerWidth * 0.35;
    })
    .sort((a, b) => (b.clientHeight * b.getBoundingClientRect().width) - (a.clientHeight * a.getBoundingClientRect().width))[0];
  const useWindow = !innerScroller;
  const scrollTarget = useWindow ? null : (innerScroller || documentScroller);
  const getHeight = () => useWindow ? Math.max(documentScroller.scrollHeight, document.body?.scrollHeight || 0) : scrollTarget.scrollHeight;
  const getTop = () => useWindow ? window.scrollY : scrollTarget.scrollTop;
  const getClientHeight = () => useWindow ? window.innerHeight : scrollTarget.clientHeight;
  const scrollBy = amount => useWindow
    ? window.scrollBy(0, amount)
    : (scrollTarget.scrollTop += amount);
  const scrollToTop = () => useWindow ? window.scrollTo(0, 0) : (scrollTarget.scrollTop = 0);

  let previousHeight = 0;
  let previousCount = 0;
  let stableRounds = 0;
  let steps = 0;
  const maxSteps = 240;

  while (steps < maxSteps) {
    const height = getHeight();
    const count = [...document.querySelectorAll('article,section,li,div,a')]
      .filter(looksLikeCard).length;
    if (height === previousHeight && count === previousCount) stableRounds++;
    else stableRounds = 0;
    previousHeight = height;
    previousCount = count;

    const atBottom = getTop() + getClientHeight() >= height - 12;
    if (atBottom && stableRounds >= 7) break;

    scrollBy(Math.max(450, Math.floor(getClientHeight() * 0.78)));
    await sleep(550);
    steps++;
  }

  await sleep(700);

  const candidates = [...document.querySelectorAll('article,section,li,div,a')].filter(looksLikeCard);
  // Keep the smallest qualifying node for each visible order card; parent wrappers
  // commonly contain several cards and should not become one giant order.
  const cards = candidates.filter(element =>
    ![...element.children].some(child => looksLikeCard(child))
  );

  const signatureCounts = new Map();
  const orders = cards.map((card, index) => {
    const rawText = (card.innerText || '').trim();
    const text = clean(rawText);
    const dateText = (text.match(datePattern) || [])[0] || '';
    const totalMatch = text.match(/bill\s+total\s*:\s*₹\s*([\d,]+(?:\.\d{1,2})?)/i);
    const itemMatch = text.match(/\b(\d+)\s+items?\b/i);
    const statusMatch = text.match(/\b(delivered|cancelled|refunded|returned|placed|processing)\b/i);
    const baseSignature = [dateText, totalMatch?.[1] || '', itemMatch?.[1] || '', text.slice(0, 220)].join('|');
    const occurrence = signatureCounts.get(baseSignature) || 0;
    signatureCounts.set(baseSignature, occurrence + 1);
    const signature = baseSignature + '|occurrence:' + occurrence;
    const link = [...card.querySelectorAll('a[href]')].find(anchor => {
      const label = clean(anchor.innerText || anchor.getAttribute('aria-label'));
      return label && !/rate\s+order/i.test(label) &&
        (datePattern.test(label) || /order\s+details|view\s+order/i.test(label));
    });
    return {
      index,
      signature,
      dateText,
      itemCount: itemMatch ? Number(itemMatch[1]) : null,
      orderTotal: totalMatch ? Number(totalMatch[1].replace(/,/g, '')) : null,
      statusText: statusMatch?.[1] || '',
      rawText: rawText.slice(0, 1200),
      detailUrl: link?.href || null
    };
  }).filter((order, index, list) =>
    order.dateText && list.findIndex(other => other.signature === order.signature) === index
  );

  const reachedBottom = getTop() + getClientHeight() >= getHeight() - 12;
  scrollToTop();
  await sleep(250);

  return {
    orders,
    diagnostics: {
      title: document.title,
      url: location.href,
      scrollSteps: steps,
      reachedBottom,
      scrollContainer: useWindow ? 'document' : (scrollTarget === innerScroller ? 'inner' : 'document-element'),
      maxStepsReached: steps >= maxSteps,
      matchedOrderCards: orders.length,
      note: 'Cards are identified from visible status, date, item count and Bill total text. The capture reads rendered UI only.'
    }
  };
}

async function openFirstClubOrderCardInPage(signature) {
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const clean = value => (value || '').replace(/\s+/g, ' ').trim();
  const datePattern = /\b(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|Mon|Tue|Wed|Thu|Fri|Sat|Sun),?\s+\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4},?\s+\d{1,2}:\d{2}\s*[AP]M\b/i;
  const qualifies = element => {
    if (!element?.getClientRects?.().length) return false;
    const text = clean(element?.innerText);
    return text.length > 20 && text.length < 1800 &&
      /bill\s+total\s*:\s*₹/i.test(text) &&
      /\b\d+\s+items?\b/i.test(text) &&
      /\b(?:delivered|cancelled|refunded|returned|placed|processing)\b/i.test(text) &&
      datePattern.test(text);
  };
  const parts = signature.split('|occurrence:');
  const occurrence = Math.max(0, Number(parts.pop()) || 0);
  const baseSignature = parts.join('|occurrence:');

  const findCard = () => {
    const candidates = [...document.querySelectorAll('article,section,li,div,a')].filter(qualifies);
    const cards = candidates.filter(element =>
      ![...element.children].some(child => qualifies(child))
    );
    const matches = cards.filter(element => {
      const text = (element.innerText || '').trim();
      const date = (clean(text).match(datePattern) || [])[0] || '';
      const amount = (clean(text).match(/bill\s+total\s*:\s*₹\s*([\d,]+(?:\.\d{1,2})?)/i) || [])[1] || '';
      const itemCount = (clean(text).match(/\b(\d+)\s+items?\b/i) || [])[1] || '';
      return [date, amount, itemCount, clean(text).slice(0, 220)].join('|') === baseSignature;
    });
    // With virtualized lists, identical-looking cards may not be mounted
    // simultaneously. Prefer the requested occurrence when present; otherwise
    // use the first mounted exact match as we walk the list in order.
    return matches[occurrence] || matches[0] || null;
  };

  // First check the current viewport/list state. If history restoration only
  // mounted the first few cards, walk downward incrementally until this exact
  // card appears. Do not restart the full history scan for each order.
  let card = findCard();
  if (!card) {
    const documentScroller = document.scrollingElement || document.documentElement;
    const innerScroller = [...document.querySelectorAll('*')]
      .filter(element => {
        const style = getComputedStyle(element);
        const rect = element.getBoundingClientRect();
        return /(auto|scroll)/i.test(style.overflowY) &&
          element.scrollHeight > element.clientHeight + 140 &&
          element.clientHeight > Math.max(220, window.innerHeight * 0.45) &&
          rect.width > window.innerWidth * 0.35;
      })
      .sort((a,b)=>(b.clientHeight*b.getBoundingClientRect().width)-(a.clientHeight*a.getBoundingClientRect().width))[0];
    const useWindow = !innerScroller;
    const target = useWindow ? null : innerScroller;
    const getHeight = () => useWindow ? Math.max(documentScroller.scrollHeight,document.body?.scrollHeight||0) : target.scrollHeight;
    const getTop = () => useWindow ? window.scrollY : target.scrollTop;
    const getClientHeight = () => useWindow ? window.innerHeight : target.clientHeight;
    const advance = amount => useWindow ? window.scrollBy(0,amount) : (target.scrollTop += amount);
    let stableBottomRounds = 0;
    let previousHeight = 0;
    let previousCount = 0;
    let steps = 0;

    while (steps < 240) {
      advance(Math.max(380,Math.floor(getClientHeight()*0.72)));
      await sleep(450);
      card = findCard();
      if (card) break;

      const height = getHeight();
      const count = document.querySelectorAll('article,section,li,div,a').length;
      const atBottom = getTop()+getClientHeight() >= height-12;
      if (atBottom && height===previousHeight && count===previousCount) stableBottomRounds++;
      else stableBottomRounds=0;
      previousHeight=height;
      previousCount=count;
      if (stableBottomRounds>=6) break;
      steps++;
    }
    if (!card) return { opened:false, reason:'target_order_not_found_after_incremental_scroll', scrollSteps:steps };
  }

  card.scrollIntoView({block:'center',behavior:'instant'});
  await sleep(100);
  const anchor = [...card.querySelectorAll('a[href]')].find(a => {
    const label = clean(a.innerText || a.getAttribute('aria-label'));
    return label && !/rate\s+order/i.test(label) &&
      (datePattern.test(label) || /order\s+details|view\s+order/i.test(label));
  });
  if (anchor?.href) return { opened:false, detailUrl:anchor.href };

  card.click();
  return { opened:true, url:location.href };
}

function readFirstClubOrderDetailsInPage() {
  const clean = value => (value || '').replace(/\s+/g, ' ').trim();
  const moneyValues = value =>
    [...String(value || '').matchAll(/₹\s*([\d,]+(?:\.\d{1,2})?)/g)]
      .map(match => Number(match[1].replace(/,/g, '')));
  const lines = (document.body?.innerText || '').split(/\r?\n/).map(clean).filter(Boolean);
  const bodyText = lines.join('\n');
  const headingText = clean([...document.querySelectorAll('h1,h2,h3,[role="heading"]')]
    .map(element => element.innerText || element.textContent).join(' '));
  const isDetailPage = /order\s+details/i.test(headingText + ' ' + bodyText.slice(0, 500)) &&
    /order\s*#\s*[A-Z0-9-]+/i.test(bodyText);

  const idMatch = bodyText.match(/order\s*#\s*([A-Z0-9-]+)/i);
  const placedMatch = bodyText.match(/your\s+order\s+was\s+placed\s+on\s+([^\n]+)/i);
  const statusMatch = bodyText.match(/\b(Delivered|Cancelled|Refunded|Returned|Processing|Placed)\b/i);
  const itemCountMatch = bodyText.match(/item\s+details\s*\(\s*(\d+)\s+items?\s*\)/i);

  const detailsIndex = lines.findIndex(line => /item\s+details\s*\(/i.test(line));
  const deliveryIndex = lines.findIndex((line, index) => index > detailsIndex && /delivery\s+information/i.test(line));
  const visibleLines = detailsIndex >= 0
    ? lines.slice(0, deliveryIndex > detailsIndex ? deliveryIndex : undefined)
    : lines.slice(0, 180);
  const rawVisibleText = visibleLines.join('\n').slice(0, 12000);

  // The visible detail layout renders each product as a title, a quantity/
  // unit-description line, then its price(s). Anchor on quantity lines to
  // avoid nested DOM wrappers and duplicate title nodes.
  const products = [];
  const seenTitles = new Set();
  const quantityLinePattern = /^(.*?)\s*(?:x|×)\s*(\d+)\s*$/i;
  for (let index = Math.max(0, detailsIndex); index < (deliveryIndex > detailsIndex ? deliveryIndex : lines.length); index++) {
    const quantityLine = lines[index];
    const quantityMatch = quantityLine.match(quantityLinePattern);
    if (!quantityMatch) continue;

    const unitDescription = clean(quantityMatch[1]);
    const quantity = Math.max(1, Number(quantityMatch[2] || 1));
    const title = lines[index - 1] || '';
    if (!title || title.length < 3 || title.length > 180 ||
        /^(?:delivered|order summary|download invoice|rate this order|item details)/i.test(title)) continue;

    const priceLines = lines.slice(index + 1, index + 4);
    const prices = priceLines.flatMap(line => moneyValues(line));
    if (!prices.length) continue;

    const titleKey = title.toLocaleLowerCase();
    if (seenTitles.has(titleKey)) continue;
    seenTitles.add(titleKey);

    const originalLineTotal = prices.length > 1 ? prices[0] : null;
    const lineTotal = prices[prices.length - 1];
    products.push({
      itemId: titleKey,
      title,
      quantity,
      unitDescription: unitDescription || null,
      originalUnitPrice: originalLineTotal == null ? null : Number((originalLineTotal / quantity).toFixed(2)),
      unitPrice: Number((lineTotal / quantity).toFixed(2)),
      originalLineTotal,
      lineTotal,
      category: 'Other',
      priceStatus: 'captured_from_visible_order_details',
      needsReview: false,
      rawText: [title, quantityLine, ...priceLines].join(' | ').slice(0, 520)
    });
  }

  // Fallback to DOM rows for any variant that renders quantity and product text
  // in a single element rather than on separate visible lines.
  if (!products.length) {
    const main = document.querySelector('main,[role="main"]') || document.body;
    const rows = [...main.querySelectorAll('li,[class*="product"],[class*="item"]')]
      .map(element => clean(element.innerText || element.textContent))
      .filter(text => text.length > 5 && text.length < 520 && moneyValues(text).length > 0);
    for (const rowText of rows) {
      const rowLines = rowText.split(/\r?\n/).map(clean).filter(Boolean);
      const quantityIndex = rowLines.findIndex(line => quantityLinePattern.test(line));
      if (quantityIndex < 1) continue;
      const title = rowLines[quantityIndex - 1];
      const quantityMatch = rowLines[quantityIndex].match(quantityLinePattern);
      const prices = moneyValues(rowText);
      if (!title || !prices.length) continue;
      const titleKey = title.toLocaleLowerCase();
      if (seenTitles.has(titleKey)) continue;
      seenTitles.add(titleKey);
      const quantity = Math.max(1, Number(quantityMatch?.[2] || 1));
      const originalLineTotal = prices.length > 1 ? prices[0] : null;
      const lineTotal = prices[prices.length - 1];
      products.push({
        itemId: titleKey, title, quantity, unitDescription: clean(quantityMatch?.[1]) || null,
        originalUnitPrice: originalLineTotal == null ? null : Number((originalLineTotal / quantity).toFixed(2)),
        unitPrice: Number((lineTotal / quantity).toFixed(2)), originalLineTotal, lineTotal,
        category: 'Other', priceStatus: 'captured_from_visible_order_details_fallback',
        needsReview: false, rawText: rowText
      });
    }
  }
  const valueAfterLabel = label => {
    const index = lines.findIndex(line => new RegExp('^' + label + '\\b', 'i').test(line));
    if (index < 0) return null;
    const parseValue = (line, stripLabel = false) => {
      const value = stripLabel
        ? line.replace(new RegExp('^' + label + '\\b\\s*[:：]?', 'i'), '').trim()
        : line.trim();
      const numeric = [...value.matchAll(/(?:₹\\s*)?([\\d,]+(?:\\.\\d{1,2})?)/g)];
      return numeric.length ? Number(numeric[numeric.length - 1][1].replace(/,/g, '')) : null;
    };
    const onLabelLine = parseValue(lines[index], true);
    if (onLabelLine != null) return onLabelLine;
    for (const nextLine of lines.slice(index + 1, index + 3)) {
      if (/^(?:items total|delivery fee|handling fee|total)\\b/i.test(nextLine)) break;
      const parsed = parseValue(nextLine);
      if (parsed != null) return parsed;
    }
    return null;
  };
  const savingsMatch = bodyText.match(/you\s+saved\s+₹\s*([\d,]+(?:\.\d{1,2})?)/i);

  return {
    isDetailPage,
    orderId: idMatch?.[1] || '',
    orderDateText: placedMatch?.[1] || '',
    statusText: statusMatch?.[1] || '',
    itemCount: itemCountMatch ? Number(itemCountMatch[1]) : null,
    products,
    itemsTotal: valueAfterLabel('Items total'),
    deliveryFee: valueAfterLabel('Delivery Fee'),
    handlingFee: valueAfterLabel('Handling Fee'),
    orderTotal: valueAfterLabel('Total'),
    savings: savingsMatch ? Number(savingsMatch[1].replace(/,/g, '')) : null,
    rawText: rawVisibleText,
    url: location.href,
    diagnostics: {
      title: document.title,
      headingText,
      productCandidates: products.length,
      productsMatched: products.length,
      bodyStart: bodyText.slice(0, 800)
    }
  };
}
