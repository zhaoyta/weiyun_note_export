(() => {
  if (window.__weiyunNoteHookLoaded) return;
  window.__weiyunNoteHookLoaded = true;

  const noteMap = new Map();
  const detailMap = new Map();
  let listMeta = { total_count: 0, finish_flag: 0 };
  let detailWaiters = [];

  const nativeFetch = window.fetch.bind(window);

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  function whichApi(url) {
    const u = String(url || '');
    if (u.includes('NotePageListGet')) return 'NotePageListGet';
    if (u.includes('NoteDetail')) return 'NoteDetail';
    return null;
  }

  function unwrapData(json) {
    if (!json || typeof json !== 'object') return null;
    let data = json.data !== undefined ? json.data : json;
    if (typeof data === 'string') {
      try {
        data = JSON.parse(data);
      } catch (_) {
        return null;
      }
    }
    return data && typeof data === 'object' ? data : null;
  }

  function publishList() {
    window.postMessage(
      {
        source: 'weiyun-note-export',
        direction: 'event',
        event: 'LIST_UPDATED',
        payload: {
          notes: [...noteMap.values()],
          total_count: listMeta.total_count || 0,
          collected: noteMap.size
        }
      },
      '*'
    );
  }

  function ingestListResponse(json) {
    const data = unwrapData(json);
    const body = data?.rsp_body?.RspMsg_body;
    if (!body) return false;
    if (data.rsp_header && Number(data.rsp_header.retcode) !== 0) return false;

    if (typeof body.total_count === 'number') listMeta.total_count = body.total_count;
    if (body.finish_flag != null) listMeta.finish_flag = body.finish_flag;

    let added = 0;
    for (const item of body.items || []) {
      const info = item?.note_basic_info;
      if (info?.note_id && !noteMap.has(info.note_id)) {
        noteMap.set(info.note_id, info);
        added += 1;
      } else if (info?.note_id) {
        noteMap.set(info.note_id, info);
      }
    }
    publishList();
    return true;
  }

  function ingestDetailResponse(json) {
    const data = unwrapData(json);
    if (!data?.rsp_header || Number(data.rsp_header.retcode) !== 0) return null;
    const item = data?.rsp_body?.RspMsg_body?.item;
    const noteId = item?.note_basic_info?.note_id;
    if (!noteId) return null;

    const packed = { item, ts: Date.now() };
    detailMap.set(noteId, packed);

    detailWaiters = detailWaiters.filter((w) => {
      if (w.noteId === noteId || w.noteId === '*') {
        clearTimeout(w.timer);
        w.resolve(packed);
        return false;
      }
      return true;
    });

    return packed;
  }

  function onApiResponse(api, responseText) {
    try {
      const json = JSON.parse(responseText);
      if (json && json.ret === -3000) return;
      if (api === 'NotePageListGet') ingestListResponse(json);
      else if (api === 'NoteDetail') ingestDetailResponse(json);
    } catch (_) {
      /* ignore */
    }
  }

  window.fetch = async function (input, init) {
    const url = typeof input === 'string' ? input : input?.url || '';
    const api = whichApi(url);
    const res = await nativeFetch(input, init);
    if (api) {
      try {
        onApiResponse(api, await res.clone().text());
      } catch (_) {
        /* ignore */
      }
    }
    return res;
  };

  const rawOpen = XMLHttpRequest.prototype.open;
  const rawSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__wyUrl = String(url || '');
    return rawOpen.call(this, method, url, ...rest);
  };
  XMLHttpRequest.prototype.send = function (body) {
    const url = this.__wyUrl || '';
    const api = whichApi(url);
    if (api) {
      this.addEventListener('load', function () {
        onApiResponse(api, this.responseText);
      });
    }
    return rawSend.call(this, body);
  };

  function waitForDetail(noteId, timeoutMs = 10000) {
    if (detailMap.has(noteId)) {
      return Promise.resolve(detailMap.get(noteId));
    }
    return new Promise((resolve, reject) => {
      const waiter = { noteId, resolve, reject, timer: null };
      waiter.timer = setTimeout(() => {
        detailWaiters = detailWaiters.filter((w) => w !== waiter);
        reject(new Error('等待 NoteDetail 超时'));
      }, timeoutMs);
      detailWaiters.push(waiter);
    });
  }

  function visible(el) {
    if (!el || !(el instanceof Element)) return false;
    const st = getComputedStyle(el);
    if (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0') {
      return false;
    }
    const r = el.getBoundingClientRect();
    return r.width > 8 && r.height > 8;
  }

  function findClickTarget(noteId, title) {
    const id = String(noteId || '');
    const shortId = id.slice(-12);
    const titleText = String(title || '').trim();

    const attrCandidates = document.querySelectorAll(
      '[data-id], [data-note-id], [data-key], [data-noteid], [id]'
    );
    for (const el of attrCandidates) {
      const blob = [
        el.getAttribute('data-id'),
        el.getAttribute('data-note-id'),
        el.getAttribute('data-key'),
        el.getAttribute('data-noteid'),
        el.id
      ]
        .filter(Boolean)
        .join('|');
      if (blob.includes(id) || (shortId && blob.includes(shortId))) {
        const clickable =
          el.closest(
            'li, a, button, [role="listitem"], [class*="item"], [class*="Item"]'
          ) || el;
        if (visible(clickable)) return clickable;
      }
    }

    if (titleText) {
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT);
      const hits = [];
      while (walker.nextNode()) {
        const el = walker.currentNode;
        if (!visible(el)) continue;
        if (el.children.length > 6) continue;
        const t = (el.textContent || '').replace(/\s+/g, ' ').trim();
        if (!t || t.length > 200) continue;
        if (t === titleText || t.startsWith(titleText)) {
          const row =
            el.closest(
              'li, [role="listitem"], [class*="note-item"], [class*="NoteItem"], [class*="list-item"], [class*="ListItem"]'
            ) || el;
          hits.push(row);
        }
      }
      hits.sort((a, b) => {
        const ra = a.getBoundingClientRect();
        const rb = b.getBoundingClientRect();
        return ra.width * ra.height - rb.width * rb.height;
      });
      for (const h of hits) {
        if (visible(h)) return h;
      }
    }

    return null;
  }

  function readEditorText() {
    const tryNodes = [];
    for (const iframe of document.querySelectorAll('iframe')) {
      try {
        const doc = iframe.contentDocument || iframe.contentWindow?.document;
        if (!doc) continue;
        if (doc.body) tryNodes.push(doc.body);
        for (const sel of ['.ql-editor', '[contenteditable="true"]', '.editor', '#editor']) {
          const n = doc.querySelector(sel);
          if (n) tryNodes.push(n);
        }
      } catch (_) {
        /* cross-origin */
      }
    }
    for (const sel of [
      '.ql-editor',
      '[contenteditable="true"]',
      '[class*="editor"] [contenteditable]'
    ]) {
      document.querySelectorAll(sel).forEach((n) => tryNodes.push(n));
    }
    let best = '';
    for (const n of tryNodes) {
      const t = (n.innerText || n.textContent || '').replace(/\u00a0/g, ' ').trim();
      if (t.length > best.length) best = t;
    }
    return best;
  }

  function htmlToText(html) {
    const d = document.createElement('div');
    d.innerHTML = html || '';
    return (d.innerText || d.textContent || '').replace(/\u00a0/g, ' ').trim();
  }

  function extractContentFromItem(item) {
    const html = item?.item_htmltext?.note_html_content;
    if (html) return htmlToText(html);
    const md =
      item?.item_markdown?.content ||
      item?.item_markdown?.note_content ||
      item?.item_markdown?.markdown_content;
    if (md) return String(md).trim();
    const article = item?.item_article?.content || item?.item_article?.note_content;
    if (article) return htmlToText(String(article));
    return '';
  }

  async function ensureNoteVisibleInList(title) {
    const selectors = [
      '[class*="note-list"]',
      '[class*="NoteList"]',
      '[class*="list-wrap"]',
      '[class*="scroll"]'
    ];
    let scroller = null;
    for (const sel of selectors) {
      for (const n of document.querySelectorAll(sel)) {
        if (n.scrollHeight > n.clientHeight + 20 && n.clientHeight > 60) {
          scroller = n;
          break;
        }
      }
      if (scroller) break;
    }
    if (!scroller) return;

    // 虚拟列表：多滚几轮直到点得到或到底
    for (let i = 0; i < 25; i++) {
      if (findClickTarget(null, title)) return;
      scroller.scrollTop = Math.min(
        scroller.scrollHeight,
        scroller.scrollTop + Math.max(scroller.clientHeight * 0.9, 200)
      );
      await sleep(200);
    }
  }

  async function fetchDetailViaUi(noteId, title) {
    const cached = detailMap.get(noteId);
    if (cached && Date.now() - cached.ts < 10 * 60 * 1000) {
      return {
        item: cached.item,
        content: extractContentFromItem(cached.item),
        source: 'cache'
      };
    }

    await ensureNoteVisibleInList(title);

    let target = findClickTarget(noteId, title);
    if (!target) {
      await ensureNoteVisibleInList(title);
      target = findClickTarget(noteId, title);
    }
    if (!target) {
      throw new Error(
        `列表中找不到「${title || noteId}」。请先在左侧列表滚动加载出该笔记后再导出`
      );
    }

    target.scrollIntoView({ block: 'center', inline: 'nearest' });
    await sleep(150);

    // 若缓存是旧笔记，先删掉等待新的
    detailMap.delete(noteId);
    const waitPromise = waitForDetail(noteId, 12000);

    try {
      target.dispatchEvent(
        new MouseEvent('mousedown', { bubbles: true, cancelable: true, view: window })
      );
      target.dispatchEvent(
        new MouseEvent('mouseup', { bubbles: true, cancelable: true, view: window })
      );
      target.dispatchEvent(
        new MouseEvent('click', { bubbles: true, cancelable: true, view: window })
      );
      if (typeof target.click === 'function') target.click();
    } catch (_) {
      target.click?.();
    }

    try {
      const packed = await waitPromise;
      return {
        item: packed.item,
        content: extractContentFromItem(packed.item),
        source: 'detail-api'
      };
    } catch (err) {
      await sleep(600);
      const editorText = readEditorText();
      if (editorText) {
        const basic = noteMap.get(noteId) || { note_id: noteId, note_title: title };
        return {
          item: { note_basic_info: basic },
          content: editorText,
          source: 'editor-dom'
        };
      }
      throw err;
    }
  }

  function hydrateNotes(notes, total_count) {
    for (const n of notes || []) {
      if (n?.note_id) noteMap.set(n.note_id, n);
    }
    if (total_count) listMeta.total_count = total_count;
    publishList();
    return getCollectedNotes();
  }

  function clearNotes() {
    noteMap.clear();
    detailMap.clear();
    listMeta = { total_count: 0, finish_flag: 0 };
    publishList();
    return getCollectedNotes();
  }

  function getCollectedNotes() {
    return {
      notes: [...noteMap.values()],
      total_count: listMeta.total_count || 0,
      collected: noteMap.size,
      detailCached: detailMap.size
    };
  }

  window.__weiyunNoteExportApi = {
    getCollectedNotes,
    fetchDetailViaUi,
    hydrateNotes,
    clearNotes,
    getTemplates: () => getCollectedNotes()
  };

  window.addEventListener('message', async (event) => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || data.source !== 'weiyun-note-export') return;

    if (data.direction === 'request') {
      const { id, method, args } = data;
      try {
        const api = window.__weiyunNoteExportApi;
        let result;
        if (method === 'getCollectedNotes') result = api.getCollectedNotes();
        else if (method === 'fetchDetailViaUi') result = await api.fetchDetailViaUi(...args);
        else if (method === 'hydrateNotes') result = api.hydrateNotes(...args);
        else if (method === 'clearNotes') result = api.clearNotes();
        else if (method === 'getTemplates') result = api.getTemplates();
        else if (method === 'ping') result = { ok: true, templates: api.getTemplates() };
        else throw new Error(`未知方法: ${method}`);

        window.postMessage(
          { source: 'weiyun-note-export', direction: 'response', id, ok: true, result },
          '*'
        );
      } catch (err) {
        window.postMessage(
          {
            source: 'weiyun-note-export',
            direction: 'response',
            id,
            ok: false,
            error: err?.message || String(err)
          },
          '*'
        );
      }
    }
  });
})();
