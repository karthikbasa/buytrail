const button = document.getElementById('capture');
const status = document.getElementById('status');
const progress = document.getElementById('progress');

async function refresh() {
  const { amazonCaptureProgress } = await chrome.storage.local.get('amazonCaptureProgress');
  if (!amazonCaptureProgress) return;
  status.textContent = amazonCaptureProgress.message || 'Ready.';
  if (amazonCaptureProgress.running) {
    button.disabled = true;
    progress.textContent = `Progress: ${amazonCaptureProgress.completed || 0} / ${amazonCaptureProgress.total || '…'}`;
  } else {
    button.disabled = false;
    progress.textContent = amazonCaptureProgress.error || (amazonCaptureProgress.done ? 'Your JSON export should be in your Downloads.' : 'Ready to capture.');
  }
}

button.addEventListener('click', async () => {
  button.disabled = true;
  status.textContent = 'Starting capture…';
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id || !tab.url?.startsWith('https://www.amazon.in/')) throw new Error('Open Amazon.in Your Orders in the active tab first.');
    const [{ result }] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => ({ title: document.title, url: location.href, text: document.body.innerText.slice(0, 500) }) });
    if (!/your orders/i.test(result?.title || '') && !/Your Orders/i.test(result?.text || '')) throw new Error('Navigate to Amazon Your Orders before starting capture.');
    await chrome.runtime.sendMessage({ type: 'START_AMAZON_CAPTURE', tabId: tab.id });
    status.textContent = 'Capture started. You can close this popup; reopen it to check progress.';
    progress.textContent = 'The extension will scan every orders page, visit each printable summary, and restore this tab.';
  } catch (error) {
    status.textContent = error.message || 'Capture failed.';
    button.disabled = false;
  }
});

refresh();
setInterval(refresh, 800);
