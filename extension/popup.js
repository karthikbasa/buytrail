const button = document.getElementById('capture');
const heading = document.getElementById('heading');
const status = document.getElementById('status');
const progress = document.getElementById('progress');

async function refresh() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const stored = await chrome.storage.local.get(['amazonCaptureProgress', 'firstclubCaptureProgress']);
  const isAmazon = /^https:\/\/www\\.amazon\\.in\//i.test(tab?.url || '');
  const isFirstClub = /firstclub/i.test(tab?.url || '');
  const active = isFirstClub ? stored.firstclubCaptureProgress : stored.amazonCaptureProgress;

  if (isFirstClub) {
    heading.textContent = 'FirstClub capture';
    button.textContent = 'Capture FirstClub orders';
    status.textContent = 'Open FirstClub → Orders → Order History. The extension will scroll, open each order, and read the visible details.';
  } else if (isAmazon) {
    heading.textContent = 'Amazon capture';
    button.textContent = 'Capture Amazon orders';
    status.textContent = 'Open Amazon.in → Your Orders. The existing Amazon capture workflow is unchanged.';
  } else {
    heading.textContent = 'Order capture';
    button.textContent = 'Capture orders';
    status.textContent = 'Open Amazon Your Orders or FirstClub Order History in the active tab.';
  }

  if (active?.running) {
    button.disabled = true;
    status.textContent = active.message || 'Capture running…';
    progress.textContent = `Progress: ${active.completed || 0} / ${active.total || '…'}`;
  } else {
    button.disabled = false;
    progress.textContent = active?.error || (active?.done ? active.message : isFirstClub
      ? 'FirstClub capture uses the rendered page only. No invoices or API traffic.'
      : 'Ready to capture.');
  }
}

button.addEventListener('click', async () => {
  button.disabled = true;
  status.textContent = 'Starting capture…';
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id || !tab.url) throw new Error('Open an order history page in the active tab first.');

    if (/^https:\/\/www\\.amazon\\.in\//i.test(tab.url)) {
      const [{ result }] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: () => ({ title: document.title, text: document.body.innerText.slice(0, 500) })
      });
      if (!/your orders/i.test(result?.title || '') && !/Your Orders/i.test(result?.text || '')) {
        throw new Error('Navigate to Amazon Your Orders before starting capture.');
      }
      await chrome.runtime.sendMessage({ type: 'START_AMAZON_CAPTURE', tabId: tab.id });
      status.textContent = 'Amazon capture started. You can close this popup and reopen it to check progress.';
    } else if (/firstclub/i.test(tab.url)) {
      const [{ result }] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: () => ({
          title: document.title,
          text: document.body.innerText.slice(0, 900)
        })
      });
      const pageText = result?.text || '';
      if (!/order history/i.test(pageText.slice(0, 700)) || /order details/i.test(pageText.slice(0, 700))) {
        throw new Error('Navigate to FirstClub Order History before starting capture.');
      }
      await chrome.runtime.sendMessage({ type: 'START_FIRSTCLUB_CAPTURE', tabId: tab.id });
      status.textContent = 'FirstClub capture started. You can close this popup and reopen it to check progress.';
    } else {
      throw new Error('Open Amazon.in Your Orders or FirstClub Order History in the active tab first.');
    }
    await refresh();
  } catch (error) {
    status.textContent = error.message || 'Capture failed.';
    button.disabled = false;
  }
});

refresh();
setInterval(refresh, 800);
