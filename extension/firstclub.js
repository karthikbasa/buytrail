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
    [...String(value || '').matchAll(/(?:₹|Rs\.?\s*)\s*([\d,]+(?:\.\d{1,2})?)/gi)]
      .map(match => Number(match[1].replace(/,/g, '')));
  const lines = (document.body?.innerText || '').split(/\r?\n/).map(clean).filter(Boolean);
  const bodyText = lines.join('\n');
  const headingText = clean([...document.querySelectorAll('h1,h2,h3,[role="heading"]')]
    .map(element => element.innerText || element.textContent).join(' '));
  const isDetailPage = /order\s+details/i.test(headingText + ' ' + bodyText.slice(0, 700)) &&
    /order\s*#\s*[A-Z0-9-]+/i.test(bodyText);

  const idMatch = bodyText.match(/order\s*#\s*([A-Z0-9-]+)/i);
  const placedMatch = bodyText.match(/your\s+order\s+was\s+placed\s+on\s+([^\n]+)/i);
  const detailsIndex = lines.findIndex(line => /item\s+details\s*\(/i.test(line));
  const summaryIndex = lines.findIndex((line,index) => index > detailsIndex && /^order\s+summary$/i.test(line));
  const sectionEnd = summaryIndex > detailsIndex ? summaryIndex : lines.length;
  const itemCountMatch = detailsIndex >= 0
    ? (lines[detailsIndex].match(/item\s+details\s*\(\s*(\d+)\s+items?\s*\)/i) || [])
    : [];
  const sectionLines = detailsIndex >= 0 ? lines.slice(detailsIndex + 1, sectionEnd) : [];
  const statusText = sectionLines.find(line => /^(?:Delivered|Cancelled|Refunded|Returned|Processing|Placed)$/i.test(line)) || '';

  // FirstClub renders each product as:
  // title → one/two price rows → size/unit description → "x" → quantity.
  // Quantity can be split into separate "x" and "1" lines, so parse on that
  // delimiter instead of attempting to infer product cards from nested DOM.
  const products = [];
  const isQuantityMarker = (line,index,all) =>
    /^(?:x|×)$/i.test(line) && /^\d+$/.test(all[index + 1] || '') ||
    /^(?:x|×)\s*\d+$/i.test(line);

  const addProduct = (block, quantity) => {
    const usable = block.filter(line =>
      line && !/^(?:Delivered|Cancelled|Refunded|Returned|Processing|Placed)$/i.test(line)
    );
    if (!usable.length) return;
    const priceIndexes = [];
    usable.forEach((line,index) => {
      if (moneyValues(line).length) priceIndexes.push(index);
    });
    const firstPriceIndex = priceIndexes.length ? priceIndexes[0] : usable.length;
    const title = clean(usable.slice(0,firstPriceIndex).join(' '));
    if (!title || title.length < 3) return;

    const prices = priceIndexes.flatMap(index => moneyValues(usable[index]));
    const unitDescription = clean(usable.slice(priceIndexes.length ? priceIndexes[priceIndexes.length-1] + 1 : firstPriceIndex).join(' ')) || null;
    const originalLineTotal = prices.length > 1 ? prices[0] : null;
    const lineTotal = prices.length ? prices[prices.length-1] : null;
    const qty = Math.max(1,Number(quantity)||1);
    const itemId = title.toLocaleLowerCase();

    products.push({
      itemId,
      title,
      quantity: qty,
      unitDescription,
      originalUnitPrice: originalLineTotal == null ? null : Number((originalLineTotal/qty).toFixed(2)),
      unitPrice: lineTotal == null ? null : Number((lineTotal/qty).toFixed(2)),
      originalLineTotal,
      lineTotal,
      category: 'Other',
      priceStatus: lineTotal == null ? 'price_not_visible' : 'captured_from_visible_order_details',
      needsReview: lineTotal == null,
      rawText: block.join(' | ').slice(0,520)
    });
  };

  if (detailsIndex >= 0) {
    let block = [];
    for (let index = detailsIndex + 1; index < sectionEnd; index++) {
      const line = lines[index];
      if (isQuantityMarker(line,index,lines)) {
        let quantity = 1;
        if (/^(?:x|×)$/i.test(line)) {
          quantity = Number(lines[index+1] || 1);
          index++;
        } else {
          quantity = Number((line.match(/^(?:x|×)\s*(\d+)$/i) || [])[1] || 1);
        }
        addProduct(block,quantity);
        block = [];
      } else {
        block.push(line);
      }
    }
    // Retain a final visible product even if the quantity marker is absent;
    // it will be marked for review if no price was available.
    if (block.some(line => moneyValues(line).length)) addProduct(block,1);
  }

  const parsePlainAmount = value => {
    const text = clean(value);
    const matches = [...text.matchAll(/(?:₹|Rs\.?\s*)?\s*([\d,]+(?:\.\d{1,2})?)/gi)];
    if (!matches.length) return null;
    const match = matches[matches.length-1][1];
    return Number(match.replace(/,/g,''));
  };
  const valuesAfterLabel = label => {
    const labelRegex = new RegExp('^' + label + '\\b\\s*[:：]?', 'i');
    const index = lines.findIndex(line => labelRegex.test(line));
    if (index < 0) return [];
    const values = [];
    const sameLine = lines[index].replace(labelRegex,'').trim();
    if (sameLine) {
      const parsed = parsePlainAmount(sameLine);
      if (parsed != null) values.push(parsed);
    }
    const stopLabels = /^(?:items\s+total|delivery\s+fee|handling\s+fee|total|you\s+saved)\b/i;
    for (let cursor=index+1; cursor<Math.min(lines.length,index+5); cursor++) {
      if (stopLabels.test(lines[cursor])) break;
      const parsed = parsePlainAmount(lines[cursor]);
      if (parsed != null) values.push(parsed);
      else if (values.length) break;
    }
    return values;
  };
  const valueAfterLabel = label => {
    const values = valuesAfterLabel(label);
    return values.length ? values[values.length-1] : null;
  };
  const itemTotals = valuesAfterLabel('Items total');
  const savingsMatch = bodyText.match(/you\s+saved\s+₹\s*([\d,]+(?:\.\d{1,2})?)/i);
  return {
    isDetailPage,
    orderId: idMatch?.[1] || '',
    orderDateText: placedMatch?.[1] || '',
    statusText,
    itemCount: itemCountMatch.length ? Number(itemCountMatch[1]) : null,
    products,
    itemsTotalOriginal: itemTotals.length > 1 ? itemTotals[0] : null,
    itemsTotal: itemTotals.length ? itemTotals[itemTotals.length-1] : null,
    deliveryFee: valueAfterLabel('Delivery Fee'),
    handlingFee: valueAfterLabel('Handling Fee'),
    orderTotal: valueAfterLabel('Total'),
    savings: savingsMatch ? Number(savingsMatch[1].replace(/,/g,'')) : null,
    rawText: detailsIndex >= 0 ? lines.slice(0, lines.findIndex((line,index)=>index>detailsIndex && /^delivery\s+information$/i.test(line)) > detailsIndex
      ? lines.findIndex((line,index)=>index>detailsIndex && /^delivery\s+information$/i.test(line))
      : undefined).join('\n').slice(0,12000) : bodyText.slice(0,12000),
    url: location.href,
    diagnostics: {
      title: document.title,
      headingText,
      productCandidates: products.length,
      productsMatched: products.length,
      extractedQuantity: products.reduce((sum,product)=>sum+product.quantity,0),
      expectedItemCount: itemCountMatch.length ? Number(itemCountMatch[1]) : null,
      bodyStart: bodyText.slice(0,1800)
    }
  };
}
