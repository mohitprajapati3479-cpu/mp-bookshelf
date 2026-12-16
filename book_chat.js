/**
 * MP Bookshelf — Book Chat & Local Storage Helpers (works 100% static on GitHub Pages & localhost)
 */

const DB_NAME = 'MPBookshelfDB';
const DB_STORE = 'custom_books';

export function isStaticHost() {
  return location.hostname.endsWith('github.io') || location.protocol === 'file:' || !['localhost', '127.0.0.1'].includes(location.hostname);
}

function openDB() {
  return new Promise((res, rej) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(DB_STORE)) db.createObjectStore(DB_STORE, { keyPath: 'id' });
    };
    req.onsuccess = () => res(req.result);
    req.onerror = () => rej(req.error);
  });
}

export async function getCustomBooks() {
  try {
    const db = await openDB();
    return await new Promise((res, rej) => {
      const tx = db.transaction(DB_STORE, 'readonly');
      const req = tx.objectStore(DB_STORE).getAll();
      req.onsuccess = () => res(req.result || []);
      req.onerror = () => rej(req.error);
    });
  } catch {
    return [];
  }
}

export async function saveCustomBook(book) {
  const db = await openDB();
  return await new Promise((res, rej) => {
    const tx = db.transaction(DB_STORE, 'readwrite');
    tx.objectStore(DB_STORE).put(book);
    tx.oncomplete = () => res(book);
    tx.onerror = () => rej(tx.error);
  });
}

export async function deleteCustomBook(id) {
  const db = await openDB();
  return await new Promise((res, rej) => {
    const tx = db.transaction(DB_STORE, 'readwrite');
    tx.objectStore(DB_STORE).delete(id);
    tx.oncomplete = () => res(true);
    tx.onerror = () => rej(tx.error);
  });
}

export function loadLocalEntries() {
  try { return JSON.parse(localStorage.getItem('mp_local_entries') || '[]'); } catch { return []; }
}

export function saveLocalEntry(entry) {
  const list = loadLocalEntries();
  list.push(entry);
  try { localStorage.setItem('mp_local_entries', JSON.stringify(list)); } catch {}
  return list;
}

export function loadLocalMeta() {
  try { return JSON.parse(localStorage.getItem('mp_local_meta') || '{"pages":{},"cats":[]}'); } catch { return { pages: {}, cats: [] }; }
}

export function saveLocalMeta(m) {
  try { localStorage.setItem('mp_local_meta', JSON.stringify(m)); } catch {}
}

export function dataUrlToBlobUrl(dataUrl) {
  if (!dataUrl || !dataUrl.startsWith('data:')) return dataUrl || '';
  const [head, b64] = dataUrl.split(',');
  const mime = (head.match(/data:([^;]+)/) || ['', 'application/pdf'])[1];
  const bin = atob(b64);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return URL.createObjectURL(new Blob([arr], { type: mime }));
}

export function getBookChatKey() {
  try { return localStorage.getItem('mp_gemini_key') || ''; } catch { return ''; }
}

export function setBookChatKey(k) {
  try {
    if (k) localStorage.setItem('mp_gemini_key', k.trim());
    else localStorage.removeItem('mp_gemini_key');
  } catch {}
}

const STOP = new Set(['the','and','for','with','that','this','from','how','what','why','when','where','who','can','you','your','are','was','were','have','has','about','into','book','books','chapter','chapters','tell','give','explain','summary','summarize','mein','kya','hai','aur','kaise','ke','ki','ka','ko','se','par','ek']);

function tokenize(q) {
  return String(q || '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(w => w.length >= 2 && !STOP.has(w));
}

export function searchBooks(books, query, scopeId = 'all', limit = 5) {
  const pool = scopeId && scopeId !== 'all' ? books.filter(b => b.id === scopeId) : books;
  const qLow = String(query || '').toLowerCase().trim();
  const terms = tokenize(query);
  const chapNumMatch = qLow.match(/(?:chapter|ch|law|rule|अध्याय)\s*(\d+)/i);
  const targetNum = chapNumMatch ? Number(chapNumMatch[1]) : null;

  const hits = [];
  for (const b of pool) {
    const bTitle = (b.title || '').toLowerCase();
    const bookBoost = terms.reduce((a, t) => a + (bTitle.includes(t) ? 4 : 0), 0);
    for (let i = 0; i < (b.chapters || []).length; i++) {
      const ch = b.chapters[i];
      const text = `${ch.title} ${ch.summary} ${(ch.points || []).join(' ')}`.toLowerCase();
      let score = bookBoost;
      if (targetNum !== null && (ch.num === targetNum || i + 1 === targetNum)) score += 10;
      for (const t of terms) {
        if ((ch.title || '').toLowerCase().includes(t)) score += 5;
        if (text.includes(t)) score += 2;
      }
      if (!terms.length && targetNum === null) score += 1;
      if (score > 0) hits.push({ book: b, chapter: ch, idx: i + 1, score });
    }
  }
  hits.sort((a, b) => b.score - a.score);
  return hits.slice(0, limit);
}

async function askGemini(apiKey, query, hits, activeBook) {
  const ctx = hits.map(h =>
    `Book: ${h.book.title}\nChapter: ${h.chapter.title} (Pages ${h.chapter.start}-${h.chapter.end})\nSummary: ${h.chapter.summary}\nKey Points: ${(h.chapter.points || []).join('; ')}`
  ).join('\n\n---\n\n');

  const prompt = `You are MP Bookshelf Assistant. Answer the user's question clearly in simple, plain language (match their language: English or Hindi/Hinglish) using ONLY the book chapter context below. Cite the exact book title, chapter title, and page numbers.\n\nActive book filter: ${activeBook ? activeBook.title : 'All Books'}\n\nContext:\n${ctx || 'No exact chapter match found.'}\n\nQuestion: ${query}`;

  const resp = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] }),
  });
  if (!resp.ok) throw new Error('Gemini API error ' + resp.status);
  const j = await resp.json();
  return j?.candidates?.[0]?.content?.parts?.[0]?.text || '';
}

export function mountBookChat({ getBooks, getActiveBookId, onOpenChapter }) {
  if (document.getElementById('mpChatDrawer')) return;

  const style = document.createElement('style');
  style.textContent = `
    #mpChatDrawer { position:fixed; top:0; right:0; bottom:0; width:min(430px, 100vw); z-index:40; background:#141a23; color:#f3f4f6; border-left:1px solid rgba(255,255,255,.14); display:flex; flex-direction:column; box-shadow:-16px 0 48px rgba(0,0,0,.55); font:14px/1.5 "Inter","Segoe UI","Noto Sans Devanagari","Noto Sans Gujarati",system-ui,sans-serif; }
    #mpChatDrawer[hidden] { display:none; }
    #mpChatDrawer header { display:flex; align-items:center; gap:8px; padding:12px 14px; border-bottom:1px solid rgba(255,255,255,.12); background:#0f141c; }
    #mpChatDrawer header h3 { margin:0; font-size:16px; font-weight:700; flex:1; }
    #mpChatDrawer .cclose { border:1px solid rgba(255,255,255,.22); background:none; color:#f3f4f6; border-radius:8px; padding:4px 10px; cursor:pointer; font-weight:600; }
    #mpChatDrawer .cbar { padding:10px 14px; border-bottom:1px solid rgba(255,255,255,.1); display:grid; gap:8px; background:#18202b; }
    #mpChatDrawer select, #mpChatDrawer input[type=password] { width:100%; background:#0f141c; color:#f3f4f6; border:1px solid rgba(255,255,255,.18); border-radius:7px; padding:7px 9px; font:inherit; font-size:13px; }
    #mpChatDrawer .cmsgs { flex:1; overflow:auto; padding:14px; display:flex; flex-direction:column; gap:12px; }
    #mpChatDrawer .msg { padding:10px 12px; border-radius:10px; max-width:94%; word-break:break-word; }
    #mpChatDrawer .msg.user { align-self:flex-end; background:#1d4ed8; color:#fff; }
    #mpChatDrawer .msg.bot { align-self:flex-start; background:#1e293b; border:1px solid rgba(255,255,255,.1); }
    #mpChatDrawer .hit { margin-top:8px; padding:8px 10px; border-radius:8px; background:rgba(255,255,255,.05); border:1px solid rgba(255,255,255,.1); }
    #mpChatDrawer .hit b { display:block; font-size:13px; color:#93c5fd; }
    #mpChatDrawer .hit small { display:block; color:#9ca3af; font-size:12px; margin-bottom:4px; }
    #mpChatDrawer .hit button { margin-top:6px; border:1px solid #60a5fa; background:rgba(96,165,250,.15); color:#bfdbfe; border-radius:6px; padding:3px 9px; font-size:12px; font-weight:600; cursor:pointer; }
    #mpChatDrawer .hit button:hover { background:#2563eb; color:#fff; }
    #mpChatDrawer #mpChatForm { display:flex; gap:8px; padding:12px 14px; border-top:1px solid rgba(255,255,255,.12); background:#0f141c; }
    #mpChatDrawer #mpChatForm input { flex:1; background:#18202b; color:#f3f4f6; border:1px solid rgba(255,255,255,.18); border-radius:8px; padding:9px 11px; font:inherit; }
    #mpChatDrawer #mpChatForm button { border:0; background:#2563eb; color:#fff; border-radius:8px; padding:9px 14px; font-weight:600; cursor:pointer; }
    #mpChatDrawer .chips { display:flex; flex-wrap:wrap; gap:6px; margin-top:6px; }
    #mpChatDrawer .chips button { border:1px solid rgba(255,255,255,.18); background:rgba(255,255,255,.05); color:#d1d5db; border-radius:999px; padding:4px 10px; font-size:12px; cursor:pointer; }
    #mpChatDrawer .chips button:hover { border-color:#60a5fa; color:#fff; }
  `;
  document.head.appendChild(style);

  const el = document.createElement('aside');
  el.id = 'mpChatDrawer';
  el.hidden = true;
  el.innerHTML = `
    <header>
      <h3>Book Chat (MP Bookshelf)</h3>
      <button type="button" class="cclose" id="mpChatKeyBtn" title="Optional Gemini API Key">AI Key</button>
      <button type="button" class="cclose" id="mpChatClose">× Close</button>
    </header>
    <div class="cbar">
      <select id="mpChatScope" aria-label="Book scope"></select>
      <form id="mpChatKeyBox" style="display:none;gap:6px;align-items:center" onsubmit="return false">
        <input type="text" autocomplete="username" hidden aria-hidden="true">
        <input type="password" id="mpChatKeyIn" autocomplete="new-password" placeholder="Optional Gemini API key (saved in browser)">
        <button type="button" class="cclose" id="mpChatKeySave">Save</button>
      </form>
    </div>
    <div class="cmsgs" id="mpChatMsgs">
      <div class="msg bot">
        Ask any question across all your books or a specific book! Works instantly offline using all 366 chapters, or add an optional Gemini key for conversational AI replies.
        <div class="chips">
          <button type="button" data-q="How to stop procrastinating?">Stop procrastinating</button>
          <button type="button" data-q="Law 15">48 Laws: Law 15</button>
          <button type="button" data-q="40% rule">Can't Hurt Me: 40% rule</button>
          <button type="button" data-q="How to say no">Don't Shut Up: Say No</button>
        </div>
      </div>
    </div>
    <form id="mpChatForm">
      <input id="mpChatInput" placeholder="Ask about any book, law, or chapter…" autocomplete="off">
      <button type="submit">Ask</button>
    </form>
  `;
  document.body.appendChild(el);

  const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;' }[c]));
  const msgs = el.querySelector('#mpChatMsgs');
  const scopeSel = el.querySelector('#mpChatScope');
  const keyBox = el.querySelector('#mpChatKeyBox');

  el.querySelector('#mpChatKeyBtn').onclick = () => {
    const show = keyBox.style.display === 'none';
    keyBox.style.display = show ? 'flex' : 'none';
    el.querySelector('#mpChatKeyIn').value = getBookChatKey();
  };
  el.querySelector('#mpChatKeySave').onclick = () => {
    setBookChatKey(el.querySelector('#mpChatKeyIn').value);
    keyBox.style.display = 'none';
    addBot('Saved API key locally in your browser.');
  };
  el.querySelector('#mpChatClose').onclick = () => { el.hidden = true; };

  function syncScope() {
    const books = getBooks();
    const curVal = scopeSel.value || (getActiveBookId?.() || 'all');
    scopeSel.innerHTML = `<option value="all">All Books (${books.length})</option>` +
      books.map(b => `<option value="${esc(b.id)}">${esc(b.title)}</option>`).join('');
    if ([...scopeSel.options].some(o => o.value === curVal)) scopeSel.value = curVal;
  }

  function addBot(html) {
    const d = document.createElement('div');
    d.className = 'msg bot';
    d.innerHTML = html;
    msgs.appendChild(d);
    msgs.scrollTop = msgs.scrollHeight;
    return d;
  }

  async function ask(q) {
    q = String(q || '').trim();
    if (!q) return;
    const u = document.createElement('div');
    u.className = 'msg user';
    u.textContent = q;
    msgs.appendChild(u);
    msgs.scrollTop = msgs.scrollHeight;

    const books = getBooks();
    const scope = scopeSel.value || 'all';
    const hits = searchBooks(books, q, scope, 4);
    const key = getBookChatKey();
    const activeBook = books.find(b => b.id === scope) || null;

    if (key) {
      const waitMsg = addBot('Thinking…');
      try {
        const aiText = await askGemini(key, q, hits, activeBook);
        waitMsg.innerHTML = `<div style="white-space:pre-wrap">${esc(aiText)}</div>` + renderHits(hits);
        bindHitButtons(waitMsg);
        msgs.scrollTop = msgs.scrollHeight;
        return;
      } catch (e) {
        waitMsg.remove();
      }
    }

    if (!hits.length) {
      addBot('No exact match found. Try keywords like a book title, chapter number, or topic (e.g. "Law 5", "procrastination", "freelancing", "SQVID").');
      return;
    }
    const bot = addBot(`<div>Found <b>${hits.length}</b> relevant chapter${hits.length > 1 ? 's' : ''}:</div>` + renderHits(hits));
    bindHitButtons(bot);
  }

  function renderHits(hits) {
    return hits.map(h => `
      <div class="hit">
        <b>${esc(h.book.title)}</b>
        <small>${esc(h.chapter.title)} · Pages ${h.chapter.start}–${h.chapter.end}</small>
        <div>${esc(h.chapter.summary)}</div>
        <button type="button" data-bid="${esc(h.book.id)}" data-idx="${h.idx}" data-pg="${h.chapter.start}">Open Chapter + PDF (p.${h.chapter.start}) →</button>
      </div>
    `).join('');
  }

  function bindHitButtons(container) {
    container.querySelectorAll('button[data-bid]').forEach(btn => {
      btn.onclick = () => onOpenChapter(btn.dataset.bid, +btn.dataset.idx, +btn.dataset.pg);
    });
  }

  el.querySelectorAll('.chips button').forEach(b => b.onclick = () => ask(b.dataset.q));
  el.querySelector('#mpChatForm').onsubmit = e => {
    e.preventDefault();
    const inp = el.querySelector('#mpChatInput');
    const q = inp.value;
    inp.value = '';
    ask(q);
  };

  return {
    open(bookId) {
      syncScope();
      if (bookId && [...scopeSel.options].some(o => o.value === bookId)) scopeSel.value = bookId;
      el.hidden = false;
      el.querySelector('#mpChatInput').focus();
    },
    close() { el.hidden = true; },
    syncScope,
  };
}
