(() => {
  // Amazon's DOM is not a public API. Keep selectors conservative and expose
  // diagnostics so we can tune them against the actual Amazon.in page.
  const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
  const text = (el, selectors) => {
    for (const selector of selectors) {
      const found = el.querySelector(selector);
      if (found && clean(found.textContent)) return clean(found.textContent);
    }
    return '';
  };
  const money = (value) => {
    const match = clean(value).match(/(?:₹|Rs\.?\s*)([\d,]+(?:\.\d{1,2})?)/i);
    return match ? Number(match[1].replace(/,/g, '')) : null;
  };
  const parseQuantity = (value) => {
    const match = clean(value).match(/\bQty\s*[:：]?\s*(\d+)\b/i);
    return match ? Number(match[1]) : 1;
  };
  const itemKey = (node, title) => {
    const href = node.href || node.closest('a')?.href || '';
    const asin = href.match(/\/(?:dp|gp\/product)\/([A-Z0-9]{10})/i)?.[1];
    return asin || href || clean(title).toLowerCase();
  };

  const candidates = [...document.querySelectorAll('[class*="order-card"], .order, [data-order-id]')];
  const unique = [...new Set(candidates)].filter((el) => el.querySelector('a[href*="order-details"], a[href*="orderID"], [class*="order-header"]'));
  const seenOrders = new Set();
  const orders = unique.map((card) => {
    const fullText = clean(card.innerText);
    const orderId = card.getAttribute('data-order-id') || (fullText.match(/\b\d{3}-\d{7}-\d{7}\b/) || [])[0] || '';
    const headerText = text(card, ['.order-header', '[class*="order-info"]', 'h5', 'h4']);
    const dateText = (fullText.match(/(?:Order placed|Ordered on)\s*[:：]?\s*([A-Za-z]{3,9}\s+\d{1,2},?\s+\d{4}|\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4})/i) || [])[1] || '';
    const totalText = (fullText.match(/(?:Total|Order Total)\s*[:：]?\s*(₹\s*[\d,]+(?:\.\d{1,2})?)/i) || [])[1] || '';
    const productNodes = [...card.querySelectorAll('.yohtmlc-product-title, [class*="product-title"], a[href*="/dp/"], a[href*="/gp/product/"]')];
    const seenItems = new Set();
    const products = productNodes.map((node) => {
      const title = clean(node.innerText || node.textContent);
      if (!title || title.length <= 2) return null;
      const itemId = itemKey(node, title);
      if (seenItems.has(itemId)) return null;
      seenItems.add(itemId);
      const itemContainer = node.closest('.a-fixed-left-grid, .yohtmlc-product, [class*="item"], li') || node.parentElement;
      const itemText = clean(itemContainer?.innerText || '');
      return {
        itemId,
        title,
        url: node.href || node.closest('a')?.href || null,
        quantity: parseQuantity(itemText),
        unitPrice: null,
        lineTotal: null,
        category: 'Other',
        priceStatus: 'not_available_on_order_list',
        needsReview: true
      };
    }).filter(Boolean);

    return {
      orderId: orderId || null,
      orderDateText: dateText,
      orderTotal: money(totalText),
      statusText: headerText || fullText.slice(0, 180),
      products,
      needsReview: true
    };
  }).filter((order) => {
    if (!order.orderId || seenOrders.has(order.orderId)) return false;
    seenOrders.add(order.orderId);
    return true;
  });

  return {
    schemaVersion: 2,
    orders,
    diagnostics: {
      title: document.title,
      url: location.href,
      candidateCards: candidates.length,
      matchedOrders: orders.length,
      itemCount: orders.reduce((sum, order) => sum + order.products.length, 0),
      note: 'Order IDs are treated as unique transactions. Item prices are left null unless explicitly exposed by the page; order totals are never allocated across items.'
    }
  };
})();
