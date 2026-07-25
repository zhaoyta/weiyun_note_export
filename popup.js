const exportBtn = document.getElementById('exportBtn');
const clearBtn = document.getElementById('clearBtn');
const statusEl = document.getElementById('status');
const detailEl = document.getElementById('detail');
const progressWrap = document.querySelector('.progress-wrap');
const progressBar = document.getElementById('progressBar');
const collectCountEl = document.getElementById('collectCount');
const collectTotalEl = document.getElementById('collectTotal');

function setStatus(text, type = 'idle') {
  statusEl.textContent = text;
  statusEl.className = `status ${type}`;
}

function setProgress(current, total) {
  progressWrap.hidden = false;
  const pct = total > 0 ? Math.round((current / total) * 100) : 0;
  progressBar.style.width = `${pct}%`;
}

function setCollect(collected, total) {
  collectCountEl.textContent = String(collected || 0);
  collectTotalEl.textContent = total ? String(total) : '?';
  if (!exportingUi) {
    if (!collected) {
      setStatus('请先滚动列表完成采集', 'idle');
    } else if (total && collected >= total) {
      setStatus(`列表已采集完成（${collected}/${total}），可以导出`, 'done');
    } else if (total) {
      setStatus(`继续滚动列表…（${collected}/${total}）`, 'running');
    } else {
      setStatus(`已采集 ${collected} 条，可继续滚动或直接导出`, 'running');
    }
  }
}

let exportingUi = false;

async function getWeiyunTab() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  const tab = tabs[0];
  if (!tab?.id || !tab.url || !/weiyun\.com/i.test(tab.url)) {
    throw new Error('请先打开并切换到微云笔记页面（www.weiyun.com）');
  }
  return tab;
}

function sendToTab(tabId, message) {
  return new Promise((resolve, reject) => {
    chrome.tabs.sendMessage(tabId, message, (response) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      resolve(response);
    });
  });
}

async function ensureScripts(tabId) {
  try {
    await sendToTab(tabId, { type: 'WEIYUN_GET_STATUS' });
    return;
  } catch (_) {
    /* inject */
  }
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ['page-hook.js'],
    world: 'MAIN'
  });
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ['lib/jszip.min.js', 'content.js']
  });
}

async function refreshStatus() {
  try {
    const tab = await getWeiyunTab();
    await ensureScripts(tab.id);
    const res = await sendToTab(tab.id, { type: 'WEIYUN_GET_STATUS' });
    if (res?.ok) setCollect(res.collected, res.total_count);
  } catch (_) {
    /* 非微云页 */
  }
}

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === 'WEIYUN_NOTES_COLLECTED') {
    setCollect(msg.collected, msg.total_count);
    return;
  }
  if (msg?.type !== 'WEIYUN_EXPORT_PROGRESS') return;
  const { phase, current = 0, total = 0, title = '' } = msg;
  if (phase === 'detail') {
    setStatus(`正在导出正文… ${current}/${total}`, 'running');
    setProgress(current, total);
    detailEl.textContent = title ? `当前：${title}` : '';
  } else if (phase === 'zip') {
    setStatus('正在打包 ZIP…', 'running');
    detailEl.textContent = '';
  }
});

exportBtn.addEventListener('click', async () => {
  exportingUi = true;
  exportBtn.disabled = true;
  clearBtn.disabled = true;
  setStatus('开始导出已采集笔记…', 'running');
  detailEl.textContent = '';
  progressWrap.hidden = true;
  progressBar.style.width = '0%';

  try {
    const tab = await getWeiyunTab();
    await ensureScripts(tab.id);
    const response = await sendToTab(tab.id, { type: 'WEIYUN_EXPORT_START' });

    if (!response?.ok) {
      throw new Error(response?.error || '导出失败');
    }

    const failHint =
      response.failCount > 0 ? `（其中 ${response.failCount} 条失败）` : '';
    setStatus(`完成：已导出 ${response.count}/${response.total} 条${failHint}`, 'done');
    setProgress(1, 1);
    detailEl.textContent = response.filename || '';
    setCollect(response.collected || response.total, response.total_count);
  } catch (err) {
    setStatus(err.message || String(err), 'error');
    detailEl.textContent = '请先滚动列表采集更多笔记，再导出';
  } finally {
    exportingUi = false;
    exportBtn.disabled = false;
    clearBtn.disabled = false;
  }
});

clearBtn.addEventListener('click', async () => {
  try {
    const tab = await getWeiyunTab();
    await ensureScripts(tab.id);
    await sendToTab(tab.id, { type: 'WEIYUN_CLEAR_COLLECTED' });
    setCollect(0, 0);
    setStatus('已清空采集缓存，请重新滚动列表', 'idle');
    detailEl.textContent = '';
  } catch (err) {
    setStatus(err.message || String(err), 'error');
  }
});

refreshStatus();
setInterval(refreshStatus, 1500);
