(() => {
  if (window.__weiyunNoteExportLoaded) return;
  window.__weiyunNoteExportLoaded = true;

  const STORAGE_KEY = 'weiyun_note_export_list_v1';
  const REQUEST_GAP_MS = 400;

  let exporting = false;
  let reqSeq = 0;
  const pending = new Map();
  /** @type {Map<string, object>} */
  let storedNotes = new Map();
  let storedTotal = 0;

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  function reportProgress(payload) {
    try {
      chrome.runtime.sendMessage({ type: 'WEIYUN_EXPORT_PROGRESS', ...payload });
    } catch (_) {
      /* ignore */
    }
  }

  function reportCollected() {
    try {
      chrome.runtime.sendMessage({
        type: 'WEIYUN_NOTES_COLLECTED',
        collected: storedNotes.size,
        total_count: storedTotal || 0
      });
    } catch (_) {
      /* ignore */
    }
  }

  async function persist() {
    const notes = [...storedNotes.values()];
    await chrome.storage.local.set({
      [STORAGE_KEY]: {
        notes,
        total_count: storedTotal,
        updatedAt: Date.now()
      }
    });
    reportCollected();
  }

  async function loadPersist() {
    const data = await chrome.storage.local.get(STORAGE_KEY);
    const pack = data?.[STORAGE_KEY];
    if (!pack?.notes?.length) return;
    for (const n of pack.notes) {
      if (n?.note_id) storedNotes.set(n.note_id, n);
    }
    storedTotal = pack.total_count || storedTotal;
    reportCollected();
  }

  function mergeNotes(notes, total_count) {
    let changed = false;
    for (const n of notes || []) {
      if (!n?.note_id) continue;
      const prev = storedNotes.get(n.note_id);
      if (!prev || JSON.stringify(prev) !== JSON.stringify(n)) {
        storedNotes.set(n.note_id, n);
        changed = true;
      }
    }
    if (total_count && total_count !== storedTotal) {
      storedTotal = total_count;
      changed = true;
    }
    if (changed) persist();
    return {
      collected: storedNotes.size,
      total_count: storedTotal,
      notes: [...storedNotes.values()]
    };
  }

  function callPage(method, args = [], timeoutMs = 120000) {
    return new Promise((resolve, reject) => {
      const id = `wy_${Date.now()}_${++reqSeq}`;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`页面桥接超时: ${method}`));
      }, timeoutMs);

      pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        }
      });

      window.postMessage(
        {
          source: 'weiyun-note-export',
          direction: 'request',
          id,
          method,
          args
        },
        '*'
      );
    });
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || data.source !== 'weiyun-note-export') return;

    if (data.direction === 'event' && data.event === 'LIST_UPDATED') {
      mergeNotes(data.payload?.notes || [], data.payload?.total_count || 0);
      return;
    }

    if (data.direction === 'response') {
      const waiter = pending.get(data.id);
      if (!waiter) return;
      pending.delete(data.id);
      if (data.ok) waiter.resolve(data.result);
      else waiter.reject(new Error(data.error || '页面接口调用失败'));
    }
  });

  async function ensureBridge() {
    try {
      return await callPage('ping', [], 3000);
    } catch (_) {
      throw new Error('无法连接页面脚本，请刷新 https://www.weiyun.com/disk/note');
    }
  }

  function formatTime(ms) {
    if (!ms) return '';
    const d = new Date(Number(ms));
    if (Number.isNaN(d.getTime())) return String(ms);
    const pad = (n) => String(n).padStart(2, '0');
    return (
      `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ` +
      `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
    );
  }

  function safeFilename(title, noteId) {
    let name = String(title || 'untitled')
      .replace(/[\\/:*?"<>|]/g, '_')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 80);
    if (!name) name = 'untitled';
    return `${name}__${String(noteId || '').slice(-8)}.txt`;
  }

  function buildTxt(basic, content) {
    return [
      basic.note_title || 'untitled',
      `创建: ${formatTime(basic.note_ctime)}`,
      `修改: ${formatTime(basic.note_mtime)}`,
      `note_id: ${basic.note_id || ''}`,
      '',
      content || basic.note_summary || '(空内容)'
    ].join('\n');
  }

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  }

  async function runExport() {
    if (typeof JSZip === 'undefined') throw new Error('JSZip 未加载');
    await ensureBridge();

    // 与页面内存合并一次
    try {
      const live = await callPage('getCollectedNotes', [], 5000);
      mergeNotes(live.notes || [], live.total_count || 0);
    } catch (_) {
      /* 用本地缓存继续 */
    }

    const list = [...storedNotes.values()];
    if (!list.length) {
      throw new Error(
        '本地还没有采集到笔记。请先在笔记页滚动左侧列表，让扩展捕获多页列表（弹窗会显示已采集数量），数量够了再点导出'
      );
    }

    reportProgress({
      phase: 'detail',
      current: 0,
      total: list.length,
      title: `将导出已采集的 ${list.length} 条`
    });

    const zip = new JSZip();
    const folder = zip.folder('weiyun-notes');
    const usedNames = new Set();
    let ok = 0;
    const errors = [];

    for (let i = 0; i < list.length; i++) {
      const basic = list[i];
      reportProgress({
        phase: 'detail',
        current: i + 1,
        total: list.length,
        title: basic.note_title || basic.note_id
      });

      try {
        const detail = await callPage(
          'fetchDetailViaUi',
          [basic.note_id, basic.note_title || ''],
          25000
        );
        const item = detail.item || {};
        const info = item.note_basic_info || basic;
        const content = detail.content || '';
        let filename = safeFilename(info.note_title, info.note_id);
        if (usedNames.has(filename)) {
          filename = safeFilename(`${info.note_title}_${i}`, info.note_id);
        }
        usedNames.add(filename);
        folder.file(filename, buildTxt(info, content));
        ok += 1;
      } catch (err) {
        errors.push(`${basic.note_id}: ${err.message || err}`);
        folder.file(
          safeFilename(basic.note_title || 'failed', basic.note_id),
          buildTxt(
            basic,
            `导出失败: ${err.message || err}\n\n摘要:\n${basic.note_summary || ''}`
          )
        );
      }

      await sleep(REQUEST_GAP_MS);
    }

    reportProgress({ phase: 'zip' });
    if (errors.length) {
      folder.file('_export_errors.txt', `失败 ${errors.length} 条:\n\n${errors.join('\n')}`);
    }

    const blob = await zip.generateAsync({ type: 'blob' });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const filename = `weiyun-notes-${stamp}.zip`;
    downloadBlob(blob, filename);

    return {
      count: ok,
      total: list.length,
      filename,
      failCount: errors.length,
      collected: list.length,
      total_count: storedTotal
    };
  }

  async function clearCollected() {
    storedNotes = new Map();
    storedTotal = 0;
    await chrome.storage.local.remove(STORAGE_KEY);
    try {
      await callPage('clearNotes', [], 3000);
    } catch (_) {
      /* ignore */
    }
    reportCollected();
    return { ok: true };
  }

  async function getStatus() {
    try {
      const live = await callPage('getCollectedNotes', [], 2000);
      mergeNotes(live.notes || [], live.total_count || 0);
    } catch (_) {
      /* ignore */
    }
    return {
      collected: storedNotes.size,
      total_count: storedTotal
    };
  }

  // 启动：恢复缓存，并灌回页面
  (async () => {
    await loadPersist();
    try {
      await ensureBridge();
      if (storedNotes.size) {
        await callPage(
          'hydrateNotes',
          [[...storedNotes.values()], storedTotal],
          5000
        );
      }
    } catch (_) {
      /* 页面未就绪 */
    }
  })();

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type === 'WEIYUN_EXPORT_START') {
      if (exporting) {
        sendResponse({ ok: false, error: '正在导出中，请稍候' });
        return;
      }
      exporting = true;
      runExport()
        .then((result) => sendResponse({ ok: true, ...result }))
        .catch((err) => sendResponse({ ok: false, error: err.message || String(err) }))
        .finally(() => {
          exporting = false;
        });
      return true;
    }

    if (msg?.type === 'WEIYUN_GET_STATUS') {
      getStatus()
        .then((s) => sendResponse({ ok: true, ...s }))
        .catch((err) => sendResponse({ ok: false, error: err.message || String(err) }));
      return true;
    }

    if (msg?.type === 'WEIYUN_CLEAR_COLLECTED') {
      clearCollected()
        .then((r) => sendResponse(r))
        .catch((err) => sendResponse({ ok: false, error: err.message || String(err) }));
      return true;
    }
  });
})();
