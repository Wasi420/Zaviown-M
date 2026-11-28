/* Zeviown add-on: product photos, stock history, bulk import.
   Loaded by index.html. Uses the app's existing db, save(), go(), toast(), etc. */

(function () {
  const s = document.createElement('style');
  s.textContent = `
.thumb{width:44px;height:44px;object-fit:cover;border-radius:8px;display:block;background:var(--blush);border:1px solid var(--line);cursor:pointer}
.ph{cursor:default}
.mut{color:var(--mute)}
.steps{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:12px;font-size:13px}
.steps span{padding:3px 10px;border-radius:99px;background:#fff;border:1px solid var(--line);color:var(--mute)}
.steps .on{background:var(--rose);border-color:var(--rose);color:#fff}
.warnbox{background:#fbf0d9;border-color:#ecd49b}.infobox{background:#eef3fb;border-color:#c9d8ef}
textarea{width:100%;padding:10px;border:1px solid var(--line);border-radius:8px;font:inherit}
.chips{display:flex;gap:8px;flex-wrap:wrap}.chips span{padding:4px 10px;border-radius:99px;background:var(--blush);font-size:13px}
.pv table{min-width:1700px}.pv td{padding:5px 4px}
.pv input:not([type=checkbox]){min-width:92px;padding:7px}
.pv input[data-f=name]{min-width:170px}.pv input[data-f=notes]{min-width:150px}
.pv .bad{border-color:var(--bad);background:#fdf0ef}.pv .wrn{border-color:#d9a441;background:#fff8e8}
.pv tr.st-error{background:#fff6f5}.pv tr.st-dup,.pv tr.st-dupfile{background:#fffaf0}
.stc{min-width:190px;font-size:13px}
.pager{display:flex;gap:8px;align-items:center;margin-top:10px}
.file{display:inline-block;cursor:pointer}
@media(max-width:760px){
.pv table{min-width:0}.pv thead{display:none}.pv table,.pv tbody{display:block}
.pv tr{display:grid;grid-template-columns:1fr 1fr;gap:6px;border:1px solid var(--line);border-radius:10px;margin-bottom:10px;padding:8px}
.pv td{display:block;border:0;padding:0}.pv td::before{content:attr(data-l);display:block;font-size:11px;color:var(--mute)}
.pv td.w2{grid-column:1/-1}.pv input:not([type=checkbox]){min-width:0}}`;
  document.head.appendChild(s);
  document.body.insertAdjacentHTML('beforeend', '<datalist id="cats"><option>Bag</option><option>Saree</option><option>Dress</option></datalist>');
})();

/* ================= Photos (stored in IndexedDB, not localStorage) ================= */
const photoDB = new Promise((ok, no) => {
  try {
    const r = indexedDB.open('zeviown_photos', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('p');
    r.onsuccess = () => ok(r.result);
    r.onerror = () => no(r.error);
  } catch (e) { no(e); }
});
photoDB.catch(() => {});
async function photoTx(mode, fn) {
  const d = await photoDB;
  return new Promise((ok, no) => {
    const t = d.transaction('p', mode), q = fn(t.objectStore('p'));
    t.oncomplete = () => ok(q && q.result);
    t.onerror = () => no(t.error);
  });
}
// New photos live in the private Supabase Storage bucket. The IndexedDB read is
// retained only as a one-time bridge for photos saved by the previous local version.
const legacyPhotoGet = id => photoTx('readonly', s => s.get(id));
const photoPath = id => `${cloudOwnerId}/${id}.jpg`;
async function photoPut(id, blob) {
  if (!sb || !cloudOwnerId) throw new Error('Cloud storage is not connected');
  const {error} = await sb.storage.from('item-photos').upload(photoPath(id), blob, {
    upsert:true, contentType:blob.type || 'image/jpeg',
  });
  if (error) throw error;
}
async function photoGet(id) {
  if (sb && cloudOwnerId) {
    const {data, error} = await sb.storage.from('item-photos').download(photoPath(id));
    if (!error && data) return data;
  }
  // If this browser still has a local copy, upload it to the shared cloud bucket.
  try {
    const old = await legacyPhotoGet(id);
    if (old && sb && cloudOwnerId) { await photoPut(id, old); return old; }
    return old || null;
  } catch (e) { return null; }
}
async function photoDel(id) {
  if (!sb || !cloudOwnerId) return;
  await sb.storage.from('item-photos').remove([photoPath(id)]).catch(() => {});
}
async function migrateLegacyPhotos() {
  const photos = (db?.items || []).filter(i => i.photo);
  if (!photos.length || !sb || !cloudOwnerId) return;
  const known = new Set();
  // List object names once rather than downloading every already-synced image.
  for (let offset = 0; ; offset += 1000) {
    const {data, error} = await sb.storage.from('item-photos').list(String(cloudOwnerId), {limit:1000, offset});
    if (error) throw error;
    (data || []).forEach(x => known.add(x.name));
    if (!data || data.length < 1000) break;
  }
  for (const item of photos) {
    const filename = `${item.id}.jpg`;
    if (known.has(filename)) continue;
    try {
      const old = await legacyPhotoGet(item.id);
      if (old) await photoPut(item.id, old);
    } catch (e) { /* missing local photos can be added again from Inventory */ }
  }
}

function shrink(file, max = 600) {
  return new Promise((ok, no) => {
    const img = new Image(), u = URL.createObjectURL(file);
    img.onload = () => {
      const k = Math.min(1, max / Math.max(img.width, img.height)), c = document.createElement('canvas');
      c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(u);
      c.toBlob(b => b ? ok(b) : no(new Error('Could not process the photo')), 'image/jpeg', 0.78);
    };
    img.onerror = () => no(new Error('That file is not a readable image'));
    img.src = u;
  });
}
const photoURL = {};
async function hydratePhotos() {
  for (const el of document.querySelectorAll('img[data-p]')) {
    const id = el.dataset.p;
    try {
      if (!photoURL[id]) { const b = await photoGet(id); if (b) photoURL[id] = URL.createObjectURL(b); }
      if (photoURL[id]) el.src = photoURL[id];
    } catch (e) {}
  }
}
const thumb = i => i.photo ? `<img class="thumb" data-p="${i.id}" alt="" onclick="viewPhoto('${i.id}')">` : '<div class="thumb ph"></div>';
const itemSub = i => {
  const t = [i.brand, i.model, i.color, i.variant].filter(Boolean).map(esc).join(' · ');
  return t ? `<div class="mut" style="font-size:12px">${t}</div>` : '';
};
async function setPhoto(id, file) {
  if (!file) return;
  const it = db.items.find(x => x.id === id); if (!it) return;
  try {
    await photoPut(id, await shrink(file));
    if (photoURL[id]) { URL.revokeObjectURL(photoURL[id]); delete photoURL[id]; }
    it.photo = true; save(); toast('Photo saved');
    if (view === 'inventory') refreshInv();
  } catch (e) { toast(e.message || 'Photo could not be saved'); }
}
async function viewPhoto(id) {
  const it = db.items.find(x => x.id === id), d = $('#dlg');
  d.innerHTML = `<h3 style="margin:0 0 8px">${esc(it ? it.name : '')}</h3><img data-p="${id}" alt="" style="max-width:min(80vw,420px);max-height:60vh;border-radius:10px">
    <div class="row" style="justify-content:center;margin-top:10px"><button class="ghost" onclick="$('#dlg').close()">Close</button></div>`;
  d.showModal(); hydratePhotos();
}
const blobToDataURL = b => new Promise(ok => { const r = new FileReader(); r.onload = () => ok(r.result); r.readAsDataURL(b); });

/* ================= Stock history + shared helpers ================= */
function logStock(it, change, reason) {
  db.stock = db.stock || [];
  db.stock.push({id: uid(), date: new Date().toISOString(), itemId: it.id, code: it.code, name: it.name, change, reason, by: me ? me.name : ''});
  // Keep full stock history so staff sales can append safely to the shared log.
}
function showStock() {
  const rows = [...(db.stock || [])].reverse().slice(0, 150), d = $('#dlg');
  d.innerHTML = `<h3 style="margin:0 0 8px">Stock history</h3><div class="scroll" style="max-height:60vh;width:min(90vw,680px);text-align:left">
    ${rows.length ? `<table style="min-width:0"><tr><th>When</th><th>Item</th><th>Change</th><th>Reason</th><th>By</th></tr>${rows.map(r =>
      `<tr><td>${fmt(r.date)}</td><td>${esc(r.name)}<div class="mut" style="font-size:12px">${esc(r.code)}</div></td><td><b>${r.change > 0 ? '+' : ''}${r.change}</b></td><td>${esc(r.reason)}</td><td>${esc(r.by)}</td></tr>`).join('')}</table>`
      : '<span class="mut">No stock movements recorded yet.</span>'}</div>
    <div class="row" style="justify-content:center;margin-top:10px"><button class="ghost" onclick="$('#dlg').close()">Close</button></div>`;
  d.showModal();
}
function findByCode(c) {
  c = String(c).toUpperCase();
  return db.items.find(i => String(i.code).toUpperCase() === c || (i.barcode && String(i.barcode).toUpperCase() === c));
}
function invFilter(i) {
  const q = (st.q || '').toLowerCase(), f = st.f || 'all';
  const ok = f === 'all' || (f === 'in' ? i.qty > 0 : f === 'out' ? i.qty === 0 : !i.photo);
  return ok && [i.name, i.code, i.barcode, i.brand, i.model, i.color, i.variant, i.supplier].join(' ').toLowerCase().includes(q);
}

/* ================= Bulk import ================= */
const FIELDS = [['name','Product name'],['brand','Brand'],['model','Model'],['cat','Category'],['code','Code / SKU'],['barcode','Barcode'],['color','Color'],['variant','Variant'],['cost','Purchase price'],['price','Selling price'],['qty','Quantity'],['supplier','Supplier'],['date','Import date'],['notes','Notes']];
const SYN = {
  name: 'name productname product item itemname title description particulars article',
  brand: 'brand make manufacturer label',
  model: 'model modelno modelnumber style design',
  cat: 'category type group producttype department',
  code: 'code sku productcode itemcode skucode itemno',
  barcode: 'barcode ean upc gtin',
  color: 'color colour shade',
  variant: 'variant size variation option',
  cost: 'purchaseprice cost costprice buyprice buyingprice purchase unitcost wholesale cp purchaserate',
  price: 'sellingprice price saleprice sellprice mrp retail retailprice sp rate',
  qty: 'quantity qty stock stockqty units pcs pieces count openingstock instock balance',
  supplier: 'supplier vendor seller source',
  date: 'importdate date purchasedate received dateadded',
  notes: 'notes note remarks remark comment comments'
};
const LOOK = {};
Object.entries(SYN).forEach(([f, s]) => s.split(' ').forEach(w => { LOOK[w] = LOOK[w] || f; }));
const norm = s => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
const FB = [[/barcode|ean|upc|gtin/, 'barcode'], [/date/, 'date'], [/sku|code/, 'code'], [/purchase|cost|buy|wholesale/, 'cost'], [/sell|price|mrp|retail|rate/, 'price'], [/qty|quant|stock|pcs|pieces|units/, 'qty'], [/supplier|vendor/, 'supplier'], [/brand|make/, 'brand'], [/model|style/, 'model'], [/categ|type|group/, 'cat'], [/colou?r/, 'color'], [/size|variant/, 'variant'], [/note|remark|comment/, 'notes'], [/name|product|item|title/, 'name']];
function guessField(h) {
  const n = norm(h);
  if (!n || n.length > 40) return '';
  if (LOOK[n]) return LOOK[n];
  for (const [re, f] of FB) if (re.test(n)) return f;
  return '';
}
const labelOf = k => (FIELDS.find(x => x[0] === k) || [0, k])[1];
const COLORS = 'black white red blue green pink purple maroon beige brown tan navy grey gray yellow orange gold silver cream peach mustard olive teal wine burgundy'.split(' ');
const cap = s => s ? s[0].toUpperCase() + s.slice(1).toLowerCase() : '';
function guessCat(name) {
  if (/saree|sari/i.test(name)) return 'Saree';
  if (/dress|gown|kurti|frock|lehenga/i.test(name)) return 'Dress';
  if (/bag|tote|clutch|purse|handbag|satchel|backpack|wallet|sling|pouch/i.test(name)) return 'Bag';
  return '';
}
const parseNum = v => {
  const s = String(v ?? '').replace(/[,\s৳$]|tk\.?|bdt|taka/gi, '');
  return /^-?\d+(\.\d+)?$/.test(s) ? parseFloat(s) : NaN;
};
function parseDate(v) {
  const s = String(v ?? '').trim(); let m, y, mo, d;
  if ((m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/))) { y = +m[1]; mo = +m[2]; d = +m[3]; }
  else if ((m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/))) { d = +m[1]; mo = +m[2]; y = +m[3]; if (y < 100) y += 2000; }
  else return null;
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}
const csvCell = v => { const s = String(v ?? ''); return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
const toCSV = rows => rows.map(r => r.map(csvCell).join(',')).join('\r\n');
function dl(name, text) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['\uFEFF' + text], {type: 'text/csv'}));
  a.download = name; a.click();
}

/* ---- readers ---- */
const libs = {};
function loadLib(url) {
  return libs[url] || (libs[url] = new Promise((ok, no) => {
    const s = document.createElement('script');
    s.src = url; s.onload = ok;
    s.onerror = () => { delete libs[url]; no(new Error('Could not load a helper library. Check your internet connection and try again.')); };
    document.head.appendChild(s);
  }));
}
const XLSX_URL = 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js';
const MAMMOTH_URL = 'https://cdnjs.cloudflare.com/ajax/libs/mammoth/1.6.0/mammoth.browser.min.js';
const PDF_URL = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js';
const PDF_WORKER = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';

function parseCSV(t, d) {
  const rows = []; let row = [], cur = '', q = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (q) { if (c === '"') { if (t[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"' && cur === '') q = true;
    else if (c === d) { row.push(cur.trim()); cur = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && t[i + 1] === '\n') i++; row.push(cur.trim()); rows.push(row); row = []; cur = ''; }
    else cur += c;
  }
  if (cur !== '' || row.length) { row.push(cur.trim()); rows.push(row); }
  return rows.filter(r => r.some(c => c !== ''));
}
function splitRows(text, d) {
  if (d === ',' || d === ';') return parseCSV(text, d);
  let rows = text.split(/\r?\n/).filter(l => l.trim()).map(l => l.split(d).map(c => c.trim()));
  if (d === '|') {
    rows = rows.map(r => { if (r[0] === '') r = r.slice(1); if (r.length && r[r.length - 1] === '') r = r.slice(0, -1); return r; })
               .filter(r => !r.every(c => /^[-:\s]*$/.test(c)));
  }
  return rows;
}
const modeOf = a => { const m = {}; let best = 0, bk = 0; a.forEach(x => { m[x] = (m[x] || 0) + 1; if (m[x] > best) { best = m[x]; bk = x; } }); return bk; };
function detectTable(text) {
  const lines = text.split(/\r?\n/).filter(l => l.trim());
  if (lines.length < 2) return null;
  const sample = lines.slice(0, 40).join('\n');
  for (const d of ['\t', '|', ';', ',', /\s{2,}/]) {
    const rows = d instanceof RegExp ? sample.split('\n').map(l => l.trim().split(d)) : splitRows(sample, d);
    if (rows.length < 2) continue;
    const counts = rows.map(r => r.length), m = modeOf(counts), min = d instanceof RegExp ? 3 : 2;
    const tol = (d === '\t' || d instanceof RegExp) ? 1 : 0;
    if (m >= min && counts.filter(c => Math.abs(c - m) <= tol).length / counts.length >= 0.7)
      return d instanceof RegExp ? text.split(/\r?\n/).filter(l => l.trim()).map(l => l.trim().split(d)) : splitRows(text, d);
  }
  return null;
}

async function readPDF(buf) {
  await loadLib(PDF_URL);
  pdfjsLib.GlobalWorkerOptions.workerSrc = PDF_WORKER;
  const pdf = await pdfjsLib.getDocument({data: buf}).promise, out = [];
  for (let p = 1; p <= pdf.numPages; p++) {
    const tc = await (await pdf.getPage(p)).getTextContent();
    const it = tc.items.filter(i => i.str.trim()).map(i => ({s: i.str, x: i.transform[4], y: i.transform[5], w: i.width}));
    it.sort((a, b) => b.y - a.y || a.x - b.x);
    const lines = [];
    for (const t of it) { const L = lines[lines.length - 1]; if (L && Math.abs(L.y - t.y) <= 3) L.items.push(t); else lines.push({y: t.y, items: [t]}); }
    for (const L of lines) {
      L.items.sort((a, b) => a.x - b.x);
      let s = '', prev = null;
      for (const t of L.items) { if (prev) { const gap = t.x - (prev.x + prev.w); s += gap > 12 ? '\t' : gap > 1 ? ' ' : ''; } s += t.s; prev = t; }
      out.push(s);
    }
  }
  return out.join('\n');
}
async function impDocx(buf) {
  await loadLib(MAMMOTH_URL);
  const r = await mammoth.convertToHtml({arrayBuffer: buf});
  const d = new DOMParser().parseFromString(r.value, 'text/html');
  const tabs = [...d.querySelectorAll('table')].map(t => [...t.rows].map(tr => [...tr.cells].map(c => c.textContent.trim())));
  if (tabs.length) {
    const all = tabs.flat(), w = Math.max(...all.map(r => r.length)), rows = all.filter(r => r.length === w);
    if (rows.length >= 2 && w >= 2) { imp.text = ''; imp.fromDoc = true; return impTable(rows); }
  }
  const text = [...d.querySelectorAll('p,li,h1,h2,h3,h4,h5,h6')].filter(e => !e.closest('table')).map(e => e.textContent.trim()).join('\n');
  await impText(text, true);
}
const cellStr = c => c instanceof Date ? new Date(c.getTime() + 12 * 3600e3).toISOString().slice(0, 10) : (c == null ? '' : String(c).trim());
async function impSheets(buf) {
  await loadLib(XLSX_URL);
  const wb = XLSX.read(buf, {type: 'array', cellDates: true});
  imp.sheets = wb.SheetNames.map(n => ({n, rows: XLSX.utils.sheet_to_json(wb.Sheets[n], {header: 1, raw: true, defval: '', blankrows: false}).map(r => r.map(cellStr))})).filter(s => s.rows.length);
  if (!imp.sheets.length) throw new Error('That workbook is empty.');
  imp.sheet = 0; imp.fromDoc = false;
  impTable(imp.sheets[0].rows);
}
function impSheet(i) { imp.sheet = +i; impTable(imp.sheets[+i].rows); }

/* ---- plain-text extraction (rules, runs fully in the browser) ---- */
const KV = /\b(name|product\s*name|product|item\s*name|item|brand|model(?:\s*no)?|category|type|sku|(?:product|item)?\s*code|barcode|colou?r|size|variant|purchase(?:\s*price)?|cost(?:\s*price)?|buying(?:\s*price)?|sell(?:ing)?(?:\s*price)?|price|mrp|qty|quantity|stock|supplier|vendor|import\s*date|date|notes?|remarks?)\s*[:=]\s*/gi;
function kvPairs(line) {
  const ms = [...line.matchAll(KV)];
  if (!ms.length) return null;
  const out = ms.map((m, i) => {
    const s = m.index + m[0].length, e = i + 1 < ms.length ? ms[i + 1].index : line.length;
    return [guessField(m[1]), line.slice(s, e).replace(/[,;|\s]+$/, '').trim()];
  }).filter(p => p[0]);
  return out.length ? out : null;
}
function freeLine(raw) {
  let s = ' ' + raw.replace(/^\s*(?:\d+[.)]|[-*•·▪●])\s+/, '') + ' ', f = {}, m;
  const take = (re, k) => { if ((m = s.match(re))) { f[k] = m[1]; s = s.replace(m[0], ' '); return true; } return false; };
  take(/\b(?:qty|quantity|stock)\s*[:=x]?\s*(\d+)\b/i, 'qty') || take(/\b(\d+)\s*(?:pcs|pc|pieces|piece|units|unit|nos)\b/i, 'qty') || take(/\bx\s*(\d+)\b/i, 'qty');
  take(/\b(?:cost|purchase|buying|buy|cp)(?:\s*price)?\s*[:=]?\s*(?:৳|tk\.?|bdt|\$)?\s*(\d[\d,]*(?:\.\d+)?)/i, 'cost');
  take(/\b(?:selling|sell|sale|sp|mrp|price)(?:\s*price)?\s*[:=]?\s*(?:৳|tk\.?|bdt|\$)?\s*(\d[\d,]*(?:\.\d+)?)/i, 'price');
  if (!f.price && (m = s.match(/(?:৳|\btk\.?|\bbdt|\$)\s*(\d[\d,]*(?:\.\d+)?)|\b(\d[\d,]*(?:\.\d+)?)\s*(?:৳|tk\b|taka\b|bdt\b)/i))) { f.price = m[1] || m[2]; s = s.replace(m[0], ' '); }
  take(/\b([A-Z]{2,}[-_]?\d{2,}[A-Z0-9-]*)\b/, 'code');
  take(/\b(\d{8,14})\b/, 'barcode');
  const cm = s.match(new RegExp('\\b(' + COLORS.join('|') + ')\\b', 'i'));
  if (cm) f.color = cap(cm[1]);
  f.name = s.replace(/[|;]+/g, ' ').replace(/\(\s*\)/g, '').replace(/\s[-–—:,]+\s/g, ' ').replace(/^[\s,\-–—:]+|[\s,\-–—:]+$/g, '').replace(/\s{2,}/g, ' ').trim();
  return f;
}
function parseFree(text) {
  const out = []; let cur = null, ctx = '';
  const flush = () => { if (cur && Object.values(cur).some(v => v)) out.push(cur); cur = null; };
  for (const raw of text.split(/\r?\n/)) {
    const l = raw.trim();
    if (!l) { flush(); continue; }
    if (/^page\s*\d+/i.test(l) || /^\d+$/.test(l) || l.length < 3) continue;
    const kv = kvPairs(l);
    if (kv) {
      if (!cur) cur = {};
      for (const [k, v] of kv) { if (cur[k]) { flush(); cur = {}; } cur[k] = v; }
      continue;
    }
    const words = l.split(/\s+/);
    if (words.length >= 2 && words.every(w => LOOK[norm(w)])) continue;
    if (!/\d/.test(l) && words.length <= 4 && /bag|saree|sari|dress|tote|clutch|purse|wallet|collection|category/i.test(l)) { flush(); ctx = guessCat(l); continue; }
    flush();
    const f = freeLine(l);
    if (!f.name || f.name.length < 2 || f.name.split(/\s+/).length > 12) continue;
    if (ctx && !f.cat) f.cat = ctx;
    if (Object.keys(f).length === 1) cur = f; else out.push(f);
  }
  flush();
  return out;
}

/* ---- import state ---- */
const imp0 = () => ({step: 'source', busy: false, raw: null, text: '', sheets: null, sheet: 0, fromDoc: false, hasHeader: true, hdrAt: 0, headers: [], data: [], map: [], rows: [], mode: 'skip', page: 0, only: false, fileName: '', hash: '', prior: null, freeText: false, summary: null, report: []});
let imp = imp0();
const PER = 50;
const impRender = () => { if (view === 'import') $('#main').innerHTML = impHTML(); };
const impStep = s => { imp.step = s; impRender(); window.scrollTo(0, 0); };
const impReset = () => { imp = imp0(); impRender(); };

async function impFile(file) {
  if (!file) return;
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  if (file.size > 15e6) return toast('That file is over 15 MB. Split it into smaller files.');
  imp = imp0(); imp.fileName = file.name; imp.busy = true; impRender();
  try {
    if (['csv', 'tsv', 'txt'].includes(ext)) await impText(await file.text(), false);
    else if (['xlsx', 'xls'].includes(ext)) await impSheets(await file.arrayBuffer());
    else if (ext === 'pdf') await impText(await readPDF(await file.arrayBuffer()), true);
    else if (ext === 'docx') await impDocx(await file.arrayBuffer());
    else if (ext === 'doc') throw new Error('Old .doc files are not supported. Open it in Word and save as .docx.');
    else throw new Error('Unsupported file type. Use CSV, Excel, PDF or Word (.docx).');
  } catch (e) { imp.busy = false; impRender(); toast(e.message || 'Could not read that file'); }
}
async function impPaste() {
  const t = ($('#imptext') || {}).value || '';
  if (!t.trim()) return toast('Paste your product list first');
  imp = imp0(); imp.fileName = 'Pasted list';
  try { await impText(t, false); } catch (e) { toast(e.message); }
}
async function impText(text, fromDoc) {
  text = text.replace(/^\uFEFF/, '');
  if (!text.trim()) throw new Error('No readable text found. A scanned PDF has no text layer; use a spreadsheet or paste the list instead.');
  imp.text = text; imp.fromDoc = !!fromDoc;
  const t = detectTable(text);
  if (t) impTable(t); else await impFree();
}
function impTable(rows) {
  imp.raw = rows.map(r => r.map(c => String(c ?? '').trim()));
  imp.freeText = false; imp.busy = false;
  setupTable(true); impStep('map');
}
function setupTable(auto) {
  const w = Math.max(...imp.raw.map(r => r.length));
  const rows = imp.raw.map(r => r.concat(Array(w - r.length).fill('')));
  if (auto) {
    let h = rows.slice(0, 8).findIndex(r => r.filter(c => LOOK[norm(c)]).length >= 2);
    if (h < 0 && rows[0].some(c => LOOK[norm(c)])) h = 0;
    imp.hasHeader = h >= 0; imp.hdrAt = Math.max(h, 0);
  }
  const hi = imp.hasHeader ? imp.hdrAt : -1;
  imp.headers = hi >= 0 ? rows[hi].map((c, j) => c || 'Column ' + (j + 1)) : rows[0].map((_, j) => 'Column ' + (j + 1));
  const hk = hi >= 0 ? rows[hi].map(norm).join('|') : null, minCells = imp.fromDoc ? Math.min(2, w) : 1;
  imp.data = rows.slice(hi + 1).filter(r => r.filter(Boolean).length >= minCells && (hk === null || r.map(norm).join('|') !== hk));
  const used = {};
  imp.map = imp.headers.map((h, j) => { const g = hi >= 0 ? guessField(h) : ''; if (!g || used[g]) return ''; used[g] = 1; return g; });
  if (!imp.hasHeader && !imp.map.includes('name')) imp.map[0] = 'name';
}
const impHdr = on => { imp.hasHeader = on; setupTable(false); impRender(); };

async function impFree() {
  const recs = parseFree(imp.text);
  if (!recs.length) { imp.busy = false; impRender(); throw new Error('Could not find any products in that text. Try the CSV template format.'); }
  imp.raw = null; imp.freeText = true;
  imp.rows = recs.map((f, i) => mkRow(f, i + 1));
  await impToPreview();
}
async function impFreeBtn() { try { await impFree(); } catch (e) { toast(e.message); } }
function mkRow(f0, n) {
  const f = {};
  FIELDS.forEach(([k]) => { f[k] = String(f0[k] ?? '').trim(); });
  const c = f.cat.toLowerCase();
  if (c === 'sari') f.cat = 'Saree'; else if (['bag', 'saree', 'dress'].includes(c)) f.cat = cap(c);
  if (!f.cat) f.cat = guessCat(f.name);
  return {n, f, on: true, issues: [], status: 'ok', dup: null, fileDup: false};
}
async function impBuild() {
  if (!imp.map.includes('name')) return toast('Choose which column is the Product name');
  imp.rows = [];
  imp.data.forEach((r, i) => {
    const f = {};
    imp.map.forEach((k, j) => { if (k && !f[k] && r[j]) f[k] = String(r[j]).trim(); });
    if (Object.keys(f).length) imp.rows.push(mkRow(f, imp.rows.length + 1));
  });
  if (!imp.rows.length) return toast('No product rows found with that column setup');
  await impToPreview();
}
async function impToPreview() {
  imp.hash = await sha(JSON.stringify(imp.raw || imp.text));
  imp.prior = (db.imports || []).find(x => x.hash === imp.hash) || null;
  imp.busy = false; imp.page = 0; impValidate(); impStep('preview');
}

/* ---- validation, duplicates ---- */
const nk = f => [f.name, f.brand, f.model, f.color, f.variant].map(norm).join('|');
function impValidate() {
  const idx = {}, keys = {};
  for (const it of db.items) {
    [it.code, it.barcode].filter(Boolean).forEach(c => { idx[String(c).toUpperCase()] = it; });
    const k = nk(it); if (!keys[k]) keys[k] = it;
  }
  const seenId = {}, seenKey = {};
  for (const r of imp.rows) {
    const f = r.f, is = []; r.dup = null; r.fileDup = false;
    const ids = [f.code, f.barcode].filter(Boolean).map(x => x.toUpperCase());
    r.dup = ids.map(i => idx[i]).find(Boolean) || (f.name ? keys[nk(f)] : null) || null;
    const k = nk(f);
    if (ids.some(i => seenId[i]) || (f.name && seenKey[k])) r.fileDup = true;
    else { ids.forEach(i => { seenId[i] = 1; }); if (f.name) seenKey[k] = 1; }
    const lenient = r.dup && imp.mode === 'skip', optional = !!r.dup;
    if (!f.name && !r.dup) is.push({t: 'e', k: 'name', m: 'Product name is missing'});
    if (!lenient) {
      if (f.price === '') { if (!optional) is.push({t: 'e', k: 'price', m: 'Selling price is missing'}); }
      else { const n = parseNum(f.price); if (isNaN(n) || n < 0) is.push({t: 'e', k: 'price', m: 'Selling price is not a valid number'}); }
      if (f.cost === '') { if (!optional) is.push({t: 'w', k: 'cost', m: 'Purchase price missing (profit will be wrong)'}); }
      else { const n = parseNum(f.cost); if (isNaN(n) || n < 0) is.push({t: 'e', k: 'cost', m: 'Purchase price is not a valid number'}); }
      if (f.qty === '') { if (!optional) is.push({t: 'w', k: 'qty', m: 'Quantity missing, stock will be 0'}); }
      else { const n = parseNum(f.qty); if (isNaN(n) || n < 0 || Math.abs(n - Math.round(n)) > 1e-9) is.push({t: 'e', k: 'qty', m: 'Quantity must be a whole number'}); }
      if (!f.cat && !optional) is.push({t: 'w', k: 'cat', m: 'Category missing, it will be saved as Other'});
      if (f.date && !parseDate(f.date)) is.push({t: 'w', k: 'date', m: 'Date not recognised, today will be used'});
    }
    r.issues = is;
    r.status = is.some(x => x.t === 'e') ? 'error' : r.fileDup ? 'dupfile' : r.dup ? 'dup' : is.length ? 'warn' : 'ok';
  }
}
function impPlan() {
  const c = {total: imp.rows.length, add: 0, upd: 0, skip: 0, err: 0, warn: 0};
  for (const r of imp.rows) {
    if (!r.on) c.skip++;
    else if (r.status === 'error') c.err++;
    else if (r.status === 'dupfile') c.skip++;
    else if (r.dup) imp.mode === 'skip' ? c.skip++ : c.upd++;
    else { c.add++; if (r.status === 'warn') c.warn++; }
  }
  return c;
}

/* ---- screens ---- */
const impSteps = () => `<div class="steps">${[['source', '1 Add list'], ['map', '2 Match columns'], ['preview', '3 Review'], ['done', '4 Done']].map(([k, l]) => `<span class="${imp.step === k ? 'on' : ''}">${l}</span>`).join('')}</div>`;
function impHTML() {
  const body = {source: impSource, map: impMap, preview: impPreview, done: impDone}[imp.step]();
  return '<h2>Bulk import products</h2>' + impSteps() + body;
}
function impSource() {
  return `<div class="card"><h3 style="margin-top:0">Add your product list</h3>
    <p class="mut">Upload a CSV, Excel (.xlsx, .xls), PDF or Word (.docx) file, or paste the list. Nothing is saved until you review it.</p>
    <div class="row"><label class="btn file">Choose file<input type="file" hidden accept=".csv,.tsv,.txt,.xlsx,.xls,.pdf,.docx" onchange="impFile(this.files[0])"></label>
    <button class="ghost" onclick="impTemplate()">Download CSV template</button></div>
    ${imp.busy ? '<p class="mut">Reading ' + esc(imp.fileName) + '…</p>' : ''}</div>
    <div class="card"><h3 style="margin-top:0">Or paste text</h3>
    <textarea id="imptext" rows="8" placeholder="Paste rows from Excel, or lines like:&#10;Leather tote bag - Black - 5 pcs - Tk 1500 (cost 900)&#10;Name: Silk saree, Color: Maroon, Price: 3800, Qty: 4"></textarea>
    <div class="row" style="margin-top:8px"><button class="btn" onclick="impPaste()">Read pasted list</button></div></div>
    <p class="mut">Photos can't come from a list. After importing, use Inventory, then filter by "No photo".</p>`;
}
function impMap() {
  const opts = sel => '<option value="">Ignore this column</option>' + FIELDS.map(([k, l]) => `<option value="${k}"${sel === k ? ' selected' : ''}>${l}</option>`).join('');
  const sample = j => esc(imp.data.slice(0, 3).map(r => r[j]).filter(Boolean).join(' · '));
  return `<div class="card"><h3 style="margin-top:0">Match your columns</h3>
    <p class="mut">${imp.data.length} rows found in ${esc(imp.fileName)}. Check that each column is matched to the right field.</p>
    ${imp.sheets && imp.sheets.length > 1 ? `<label>Sheet<select style="max-width:260px" onchange="impSheet(this.value)">${imp.sheets.map((s, i) => `<option value="${i}"${i === imp.sheet ? ' selected' : ''}>${esc(s.n)}</option>`).join('')}</select></label><br><br>` : ''}
    <label class="row"><input type="checkbox" style="width:auto" ${imp.hasHeader ? 'checked' : ''} onchange="impHdr(this.checked)"> First row contains column titles</label>
    <div class="scroll"><table style="min-width:520px"><tr><th>Your column</th><th>Sample values</th><th>Import as</th></tr>
    ${imp.headers.map((h, j) => `<tr><td>${esc(h)}</td><td class="mut">${sample(j)}</td><td><select onchange="imp.map[${j}]=this.value">${opts(imp.map[j])}</select></td></tr>`).join('')}</table></div>
    <div class="row" style="margin-top:12px"><button class="ghost" onclick="impReset()">Back</button>
    ${imp.text ? '<button class="ghost" onclick="impFreeBtn()">Read as plain text instead</button>' : ''}
    <button class="btn" onclick="impBuild()">Continue to review</button></div></div>`;
}
function chipsHTML(c) {
  return `<span><b>${c.add}</b> new</span><span><b>${c.upd}</b> to update</span><span><b>${c.skip}</b> skipped</span><span><b>${c.err}</b> errors</span><span><b>${c.warn}</b> with warnings</span>`;
}
function statusHTML(r) {
  const m = r.issues.map(x => esc(x.m)).join('; ');
  if (r.status === 'error') return `<span class="pill out">Fix</span> ${m}`;
  if (r.status === 'dupfile') return '<span class="pill low">Repeated</span> This product appears earlier in the list';
  if (r.status === 'dup') {
    const a = imp.mode === 'skip' ? 'will be skipped' : imp.mode === 'update' ? 'details will be updated' : 'details updated, stock added';
    return `<span class="pill low">Already exists</span> ${esc(r.dup.name)} (${esc(r.dup.code)}) ${a}`;
  }
  if (r.status === 'warn') return `<span class="pill low">Check</span> ${m}`;
  return '<span class="pill in">Ready</span>';
}
function impRow(i) {
  const r = imp.rows[i], f = r.f;
  const inp = (k, w2) => `<td data-l="${labelOf(k)}"${w2 ? ' class="w2"' : ''}><input data-f="${k}" value="${esc(f[k])}" ${k === 'cat' ? 'list="cats"' : ''} ${['cost', 'price', 'qty'].includes(k) ? 'inputmode="decimal"' : ''} ${k === 'code' ? 'placeholder="auto"' : ''} oninput="impEdit(${i},'${k}',this.value)"></td>`;
  return `<tr id="r${i}" class="st-${r.status}"><td data-l="Include"><input type="checkbox" ${r.on ? 'checked' : ''} onchange="imp.rows[${i}].on=this.checked;impUI()"></td>
    <td data-l="Status" class="w2 stc">${statusHTML(r)}</td>${FIELDS.map(([k]) => inp(k, k === 'name' || k === 'notes')).join('')}
    <td><button class="ghost danger" onclick="impDel(${i})">Remove</button></td></tr>`;
}
function impPreview() {
  const c = impPlan(), pending = ['error', 'warn', 'dup', 'dupfile'];
  const list = imp.rows.map((r, i) => i).filter(i => !imp.only || pending.includes(imp.rows[i].status));
  const pages = Math.max(1, Math.ceil(list.length / PER)); imp.page = Math.min(imp.page, pages - 1);
  const show = list.slice(imp.page * PER, imp.page * PER + PER);
  return `${imp.prior ? `<div class="card warnbox">This list was already imported on ${fmt(imp.prior.date)} (${imp.prior.added} added). Keep "Skip existing products" selected so stock isn't counted twice.</div>` : ''}
    ${imp.freeText ? '<div class="card infobox">This list was read from plain text. Check every row before importing.</div>' : ''}
    <div class="card"><div class="chips" id="chips">${chipsHTML(c)}</div>
    <div style="margin-top:12px"><b>If a product already exists:</b>
    ${[['skip', 'Skip existing products'], ['update', 'Update details only (stock unchanged)'], ['add', 'Update details and add the imported quantity to stock']].map(([v, l]) => `<label class="row" style="margin-top:6px"><input type="radio" name="impmode" style="width:auto" value="${v}" ${imp.mode === v ? 'checked' : ''} onchange="imp.mode='${v}';impUI()"> ${l}</label>`).join('')}</div>
    <label class="row" style="margin-top:10px"><input type="checkbox" style="width:auto" ${imp.only ? 'checked' : ''} onchange="imp.only=this.checked;imp.page=0;impRender()"> Show only rows that need attention</label></div>
    <div class="card pv scroll"><table><thead><tr><th>Include</th><th>Status</th>${FIELDS.map(([, l]) => `<th>${l}</th>`).join('')}<th></th></tr></thead>
    <tbody id="pvbody">${show.map(impRow).join('') || '<tr><td colspan="17" class="mut">Nothing to show.</td></tr>'}</tbody></table>
    <div class="pager"><button class="ghost" ${imp.page ? '' : 'disabled'} onclick="imp.page--;impRender()">Previous</button><span class="mut">Page ${imp.page + 1} of ${pages} · ${list.length} rows</span><button class="ghost" ${imp.page < pages - 1 ? '' : 'disabled'} onclick="imp.page++;impRender()">Next</button></div></div>
    <div class="card row"><button class="ghost" onclick="impReset()">Start over</button><button class="ghost" onclick="impDropErrors()">Remove rows with errors</button>
    <button class="btn" id="impbtn" onclick="impCommit()">${impBtnText(c)}</button></div>`;
}
const impBtnText = c => `Import ${c.add + c.upd} product${c.add + c.upd === 1 ? '' : 's'}`;
function impEdit(i, k, v) { imp.rows[i].f[k] = v; impUI(); }
function impDel(i) { imp.rows.splice(i, 1); impValidate(); impRender(); }
function impDropErrors() { imp.rows = imp.rows.filter(r => r.status !== 'error'); impValidate(); impRender(); }
function impUI() {
  impValidate();
  const c = impPlan(), ch = $('#chips'), b = $('#impbtn');
  if (ch) ch.innerHTML = chipsHTML(c);
  if (b) { b.textContent = impBtnText(c); b.disabled = !(c.add + c.upd); }
  document.querySelectorAll('#pvbody tr[id]').forEach(tr => {
    const r = imp.rows[+tr.id.slice(1)]; if (!r) return;
    tr.className = 'st-' + r.status;
    tr.querySelector('.stc').innerHTML = statusHTML(r);
    tr.querySelectorAll('[data-f]').forEach(el => {
      const x = r.issues.find(z => z.k === el.dataset.f);
      el.classList.toggle('bad', !!x && x.t === 'e'); el.classList.toggle('wrn', !!x && x.t === 'w');
    });
  });
}

/* ---- commit ---- */
function impCommit() {
  impValidate();
  const plan = impPlan();
  if (!plan.add && !plan.upd) return toast('Nothing to import');
  if (imp.prior && imp.mode === 'add' && !confirm('This list was imported before. Adding quantities again will double that stock. Continue?')) return;
  const snap = JSON.stringify(db), now = new Date().toISOString(), reason = 'Import: ' + imp.fileName;
  const used = new Set();
  db.items.forEach(i => { used.add(String(i.code).toUpperCase()); if (i.barcode) used.add(String(i.barcode).toUpperCase()); });
  const S = {total: imp.rows.length, added: 0, updated: 0, skipped: 0, errors: 0}, rep = [];
  for (const r of imp.rows) {
    const f = r.f;
    if (!r.on) { S.skipped++; rep.push([r, 'Skipped', 'Left unchecked']); continue; }
    if (r.status === 'error') { S.errors++; rep.push([r, 'Error', r.issues.filter(x => x.t === 'e').map(x => x.m).join('; ')]); continue; }
    if (r.status === 'dupfile') { S.skipped++; rep.push([r, 'Skipped', 'Repeated earlier in this list']); continue; }
    if (r.dup) {
      const it = r.dup;
      if (imp.mode === 'skip') { S.skipped++; rep.push([r, 'Skipped', 'Already in inventory as ' + it.code]); continue; }
      ['brand', 'model', 'cat', 'color', 'variant', 'supplier', 'notes'].forEach(k => { if (f[k]) it[k] = f[k]; });
      if (f.barcode && !it.barcode && !used.has(f.barcode.toUpperCase())) { it.barcode = f.barcode; used.add(f.barcode.toUpperCase()); }
      if (f.cost !== '') it.cost = parseNum(f.cost);
      if (f.price !== '') it.price = parseNum(f.price);
      if (imp.mode === 'add' && f.qty !== '') { const q = Math.round(parseNum(f.qty)); if (q) { it.qty += q; logStock(it, q, reason); } }
      S.updated++; rep.push([r, 'Updated', it.code]); continue;
    }
    let code = f.code.toUpperCase();
    if (!code) { do { code = 'ZV' + (++db.seq); } while (used.has(code)); }
    used.add(code); if (f.barcode) used.add(f.barcode.toUpperCase());
    const it = {id: uid(), code, name: f.name, cat: f.cat || 'Other', cost: parseNum(f.cost) || 0, price: parseNum(f.price), qty: f.qty === '' ? 0 : Math.round(parseNum(f.qty)), sold: 0, added: now,
      brand: f.brand, model: f.model, color: f.color, variant: f.variant, supplier: f.supplier, barcode: f.barcode, notes: f.notes, importDate: parseDate(f.date) || now.slice(0, 10), src: 'import'};
    db.items.push(it);
    if (it.qty) logStock(it, it.qty, reason + ' (initial stock)');
    S.added++; rep.push([r, 'Added', code]);
  }
  db.imports = db.imports || [];
  db.imports.push({id: uid(), date: now, by: me.name, name: imp.fileName, hash: imp.hash, added: S.added, updated: S.updated, skipped: S.skipped, errors: S.errors});
  if (!save()) { db = JSON.parse(snap); return; }
  imp.summary = S; imp.report = rep; toast('Import finished'); impStep('done');
}
function impDone() {
  const s = imp.summary, rest = imp.report.filter(x => x[1] !== 'Added');
  return `<div class="stats"><div class="stat"><b>${s.total}</b><span>Total products in list</span></div><div class="stat"><b>${s.added}</b><span>Imported</span></div>
    <div class="stat"><b>${s.updated}</b><span>Updated</span></div><div class="stat"><b>${s.skipped}</b><span>Skipped</span></div><div class="stat"><b>${s.errors}</b><span>Errors</span></div></div>
    ${rest.length ? `<div class="card scroll"><h3 style="margin-top:0">Not added as new products</h3><table style="min-width:480px"><tr><th>Row</th><th>Product</th><th>Result</th><th>Details</th></tr>
    ${rest.slice(0, 100).map(([r, a, d]) => `<tr><td>${r.n}</td><td>${esc(r.f.name || r.f.code)}</td><td>${a}</td><td>${esc(d)}</td></tr>`).join('')}</table>
    ${rest.length > 100 ? `<p class="mut">Showing 100 of ${rest.length}. Download the report for the full list.</p>` : ''}</div>` : ''}
    <div class="card row"><button class="btn" onclick="go('inventory')">Open inventory</button><button class="ghost" onclick="impReport()">Download report</button><button class="ghost" onclick="impReset()">Import another list</button></div>`;
}
function impReport() {
  dl('zeviown-import-report.csv', toCSV([['Row', 'Result', 'Details', ...FIELDS.map(x => x[1])], ...imp.report.map(([r, a, d]) => [r.n, a, d, ...FIELDS.map(([k]) => r.f[k])])]));
}
function impTemplate() {
  dl('zeviown-import-template.csv', toCSV([FIELDS.map(x => x[1]),
    ['Leather tote', 'Zeviown', 'T-100', 'Bag', '', '', 'Black', 'Medium', '800', '1500', '10', 'Dhaka Leather', '2026-11-28', 'New season'],
    ['Silk saree', '', 'S-22', 'Saree', '', '', 'Maroon', '', '2200', '3800', '4', 'Rajshahi Silk Hub', '2026-11-28', '']]));
}
