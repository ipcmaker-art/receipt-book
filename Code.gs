/**
 * ============================================================================
 *  제이비지 영수증 장부 — 백엔드 (Google Apps Script)
 * ----------------------------------------------------------------------------
 *  화면: GitHub Pages (index.html)  ·  저장: 구글 시트 + 드라이브
 *  로그인 없음. 접속하면 바로 영수증 등록.
 *
 *  POST { action: ... }
 *    info                     준비 상태(시트·폴더·키) 확인
 *    branches                 지점 목록
 *    readreceipt  {base64,mimeType}   영수증 사진 → 품목 8칸 추출(제미나이)
 *    save         {rows, photo}       품목 행들 저장(+사진 1장 보관)
 *    list         {from,to,branch,store,item}  조회
 *    update       {row, fields}       한 행 수정
 *    delete       {rows:[n,...]}      행 삭제(묶음 사진이 남지 않으면 사진도 휴지통)
 *  GET  ?action=info|branches|list...  (같은 동작, 읽기 전용 확인용)
 * ========================================================================== */

var CONFIG = {
  SHEET_TITLE: '제이비지_영수증_장부_DB',
  FOLDER_NAME: '영수증전용_사진',
  PROP_SHEET_ID: 'RECEIPT_SHEET_ID',
  PROP_FOLDER_ID: 'RECEIPT_FOLDER_ID',
  PROP_GEMINI_KEY: 'GEMINI_API_KEY',
  TAB_ROWS: '영수증내역',
  TAB_BRANCHES: '지점',
  TZ: 'Asia/Seoul',
  // 앞 모델이 404(없는 모델)·429(한도)·503·5xx(붐빔)면 다음 모델로 넘어간다.
  GEMINI_MODELS: ['gemini-3.5-flash-lite', 'gemini-2.5-flash', 'gemini-flash-latest'],
  GEMINI_MAX_OUTPUT_TOKENS: 4096,
  MAX_PHOTO_BASE64: 8 * 1024 * 1024,
  DEFAULT_BRANCHES: ['본사', '칠곡점', '중방점', '진천점', '성서점', '월성점', '수성점', '중리점', '본리점', '봉무점'],
  SITE_URL: 'https://ipcmaker-art.github.io/receipt-book/'
};

/** 시트 열 순서 — 앞 8칸이 장부 그 자체(요청 순서 그대로). 뒤는 관리용. */
var HEADERS = [
  '날짜', '지점명', '상호', '상품명', '단위', '수량', '단가', '합계',
  '등록일시', '영수증사진ID', '영수증사진URL', '묶음ID', '행ID'
];
var COL = {
  date: 1, branch: 2, store: 3, item: 4, unit: 5, qty: 6, price: 7, total: 8,
  createdAt: 9, photoId: 10, photoUrl: 11, batchId: 12, rowId: 13
};

/* ---------------------------------------------------------------- 진입점 */

function doPost(e) {
  var out;
  try {
    var body = {};
    if (e && e.postData && e.postData.contents) {
      body = JSON.parse(e.postData.contents);
    } else if (e && e.parameter) {
      body = e.parameter;
    }
    out = api_(body);
  } catch (err) {
    out = { ok: false, code: 'server', error: '처리 중 오류가 났습니다: ' + msg_(err) };
  }
  return json_(out);
}

function doGet(e) {
  var p = (e && e.parameter) || {};
  if (p.action) {
    var body = {};
    for (var k in p) body[k] = p[k];
    var out;
    try { out = api_(body); } catch (err) { out = { ok: false, code: 'server', error: msg_(err) }; }
    return json_(out);
  }
  var html = '<!doctype html><html lang="ko"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>영수증 장부 — 서버</title>' +
    '<style>body{font-family:-apple-system,"Malgun Gothic",sans-serif;background:#f6f7f9;color:#1c2431;margin:0;' +
    'display:flex;min-height:100vh;align-items:center;justify-content:center}' +
    '.b{background:#fff;padding:38px 34px;border-radius:18px;box-shadow:0 10px 34px rgba(23,35,64,.08);max-width:520px}' +
    'h1{font-size:20px;margin:0 0 10px}p{color:#5b6474;line-height:1.65;margin:0 0 18px;font-size:14px}' +
    'a{display:inline-block;background:#173a5e;color:#fff;text-decoration:none;padding:12px 20px;border-radius:10px;font-weight:600;font-size:14px}' +
    'code{background:#eef1f5;padding:2px 6px;border-radius:5px;font-size:12px}</style></head><body>' +
    '<div class="b"><h1>🧾 영수증 장부 서버</h1>' +
    '<p>이 주소는 앱의 저장·인식 서버입니다. 화면은 아래 주소에서 엽니다.</p>' +
    '<p><a href="' + CONFIG.SITE_URL + '">영수증 장부 열기</a></p>' +
    '<p style="font-size:12px;color:#8a93a3;margin-top:18px">상태 확인: <code>?action=info</code></p></div></body></html>';
  return HtmlService.createHtmlOutput(html).setTitle('영수증 장부 서버');
}

function api_(body) {
  var action = String((body && body.action) || '').trim().toLowerCase();
  if (!action) return { ok: false, code: 'bad-request', error: 'action 이 없습니다.' };
  if (action === 'info') return info_();
  if (action === 'branches') return { ok: true, branches: branches_() };
  if (action === 'readreceipt' || action === 'receipttext') return readReceipt_(body);
  if (action === 'save') return saveRows_(body);
  if (action === 'list' || action === 'search') return listRows_(body);
  if (action === 'update') return updateRow_(body);
  if (action === 'delete') return deleteRows_(body);
  return { ok: false, code: 'bad-request', error: '알 수 없는 action: ' + action };
}

/* ------------------------------------------------------------ 시트 · 폴더 */

function props_() { return PropertiesService.getScriptProperties(); }
function prop_(k) { try { return String(props_().getProperty(k) || '').trim(); } catch (e) { return ''; } }
function msg_(err) { return String((err && err.message) ? err.message : err || ''); }
function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
function today_() { return Utilities.formatDate(new Date(), CONFIG.TZ, 'yyyy-MM-dd'); }
function nowStamp_() { return Utilities.formatDate(new Date(), CONFIG.TZ, 'yyyy-MM-dd HH:mm:ss'); }

/** 시트와 사진 폴더를 확보한다(없으면 만든다). */
function setup_() {
  var p = props_();
  var sheetId = prop_(CONFIG.PROP_SHEET_ID);
  var ss = null;
  if (sheetId) {
    try { ss = SpreadsheetApp.openById(sheetId); } catch (e) { ss = null; }
  }
  if (!ss) {
    ss = SpreadsheetApp.create(CONFIG.SHEET_TITLE);
    p.setProperty(CONFIG.PROP_SHEET_ID, ss.getId());
  }

  var sh = ss.getSheetByName(CONFIG.TAB_ROWS);
  if (!sh) {
    var first = ss.getSheets()[0];
    sh = first;
    sh.setName(CONFIG.TAB_ROWS);
    sh.getRange(1, 1, 1, HEADERS.length).setValues([HEADERS]);
  }
  if (sh.getLastRow() === 0) {
    sh.getRange(1, 1, 1, HEADERS.length).setValues([HEADERS]);
  }
  // 머리글 굵게·바탕, 날짜 열은 글자 그대로(YYYY-MM-DD) — 매번 확인하는 대신 첫 1회만
  if (!prop_('FORMATTED')) {
    sh.getRange(1, 1, 1, HEADERS.length).setFontWeight('bold').setBackground('#eef2f7').setFontColor('#1c2431');
    sh.getRange(2, 1, sh.getMaxRows() - 1, 1).setNumberFormat('@');
    sh.setFrozenRows(1);
    sh.setColumnWidth(COL.date, 96);
    sh.setColumnWidth(COL.branch, 88);
    sh.setColumnWidth(COL.store, 170);
    sh.setColumnWidth(COL.item, 190);
    sh.setColumnWidth(COL.unit, 56);
    sh.setColumnWidth(COL.qty, 62);
    sh.setColumnWidth(COL.price, 92);
    sh.setColumnWidth(COL.total, 100);
    p.setProperty('FORMATTED', '1');
  }

  // 지점 탭
  var bs = ss.getSheetByName(CONFIG.TAB_BRANCHES);
  if (!bs) {
    bs = ss.insertSheet(CONFIG.TAB_BRANCHES);
    bs.getRange(1, 1).setValue('지점명');
    bs.getRange(1, 1).setFontWeight('bold').setBackground('#eef2f7');
    bs.getRange(2, 1, CONFIG.DEFAULT_BRANCHES.length, 1).setValues(CONFIG.DEFAULT_BRANCHES.map(function (b) { return [b]; }));
    bs.setFrozenRows(1);
  }

  // 사진 폴더
  var folderId = prop_(CONFIG.PROP_FOLDER_ID);
  var folder = null;
  if (folderId) {
    try { folder = DriveApp.getFolderById(folderId); } catch (e) { folder = null; }
  }
  if (!folder) {
    var found = DriveApp.getFoldersByName(CONFIG.FOLDER_NAME);
    folder = found.hasNext() ? found.next() : DriveApp.createFolder(CONFIG.FOLDER_NAME);
    p.setProperty(CONFIG.PROP_FOLDER_ID, folder.getId());
  }

  return { ss: ss, sheet: sh, folder: folder };
}

function sheet_() { return setup_().sheet; }

function info_() {
  var st = setup_();
  var key = prop_(CONFIG.PROP_GEMINI_KEY);
  return {
    ok: true,
    sheetId: st.ss.getId(),
    sheetUrl: st.ss.getUrl(),
    sheetTitle: st.ss.getName(),
    folderId: st.folder.getId(),
    folderName: st.folder.getName(),
    rows: Math.max(0, st.sheet.getLastRow() - 1),
    gemini: key ? 'ready' : 'no-key',
    today: today_(),
    siteUrl: CONFIG.SITE_URL
  };
}

function branches_() {
  var out = [];
  var seen = {};
  function add(name) {
    var n = String(name || '').trim();
    if (!n || seen[n]) return;
    seen[n] = 1;
    out.push(n);
  }
  CONFIG.DEFAULT_BRANCHES.forEach(add);
  try {
    var bs = setup_().ss.getSheetByName(CONFIG.TAB_BRANCHES);
    if (bs && bs.getLastRow() > 1) {
      bs.getRange(2, 1, bs.getLastRow() - 1, 1).getValues().forEach(function (r) { add(r[0]); });
    }
  } catch (e) {}
  return out;
}

/* ------------------------------------------------------------ 행 읽기/쓰기 */

function cellDate_(v) {
  if (v === null || v === undefined || v === '') return '';
  if (Object.prototype.toString.call(v) === '[object Date]') {
    return Utilities.formatDate(v, CONFIG.TZ, 'yyyy-MM-dd');
  }
  return String(v).trim().replace(/\./g, '-').replace(/\s+/g, '').slice(0, 10);
}
function num_(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number') return isFinite(v) ? v : '';
  var s = String(v).replace(/[,\s원₩]/g, '').replace(/[^\d.\-]/g, '');
  if (!s) return '';
  var n = Number(s);
  return isFinite(n) ? n : '';
}

function readRows_(sh) {
  var last = sh.getLastRow();
  if (last < 2) return [];
  var values = sh.getRange(2, 1, last - 1, HEADERS.length).getValues();
  var rows = [];
  for (var i = 0; i < values.length; i++) {
    var v = values[i];
    var item = String(v[COL.item - 1] || '').trim();
    var store = String(v[COL.store - 1] || '').trim();
    var date = cellDate_(v[COL.date - 1]);
    if (!item && !store && !date) continue;   // 빈 줄
    rows.push({
      row: i + 2,
      date: date,
      branch: String(v[COL.branch - 1] || '').trim(),
      store: store,
      item: item,
      unit: String(v[COL.unit - 1] || '').trim(),
      qty: num_(v[COL.qty - 1]),
      price: num_(v[COL.price - 1]),
      total: num_(v[COL.total - 1]),
      createdAt: String(v[COL.createdAt - 1] || ''),
      photoId: String(v[COL.photoId - 1] || ''),
      photoUrl: String(v[COL.photoUrl - 1] || ''),
      batchId: String(v[COL.batchId - 1] || ''),
      rowId: String(v[COL.rowId - 1] || '')
    });
  }
  return rows;
}

function listRows_(body) {
  var sh = sheet_();
  var all = readRows_(sh);
  var from = String(body.from || '').trim();
  var to = String(body.to || '').trim();
  var branch = String(body.branch || '').trim();
  var store = String(body.store || '').trim();
  var item = String(body.item || '').trim();

  var rows = all.filter(function (r) {
    if (from && (!r.date || r.date < from)) return false;
    if (to && (!r.date || r.date > to)) return false;
    if (branch && r.branch !== branch) return false;
    if (store && r.store.indexOf(store) === -1) return false;
    if (item && (r.item.indexOf(item) === -1 && r.store.indexOf(item) === -1)) return false;
    return true;
  });
  rows.sort(function (a, b) {
    if (a.date !== b.date) return a.date < b.date ? -1 : 1;
    return a.row - b.row;
  });
  var sum = 0;
  rows.forEach(function (r) { if (typeof r.total === 'number') sum += r.total; });

  return { ok: true, rows: rows, count: rows.length, total: sum, allCount: all.length };
}

/* ------------------------------------------------------------------- 저장 */

function saveRows_(body) {
  var input = body.rows;
  if (!input || !input.length) return { ok: false, code: 'empty', error: '저장할 품목이 없습니다.' };

  var photoList = [];
  if (body.photos && body.photos.length) photoList = body.photos.slice();
  else if (body.photo && body.photo.base64) photoList = [body.photo];

  var photoId = '';
  var photoUrl = '';
  if (photoList.length) {
    var ids = [], urls = [], names = [];
    for (var pi = 0; pi < photoList.length; pi++) {
      var saved = savePhoto_(photoList[pi]);
      if (!saved.ok) return saved;
      ids.push(saved.id); urls.push(saved.url); names.push(saved.name);
    }
    photoId = ids.join(',');
    photoUrl = urls[0] || '';
  }

  var batchId = 'B' + Utilities.formatDate(new Date(), CONFIG.TZ, 'yyyyMMddHHmmss') +
    '-' + Math.floor(Math.random() * 900 + 100);
  var stamp = nowStamp_();

  var rows = input.map(function (r, idx) {
    var qty = num_(r.qty);
    var price = num_(r.price);
    var total = num_(r.total);
    if (total === '' && qty !== '' && price !== '') total = Math.round(qty * price);
    if (price === '' && qty !== '' && total !== '') price = Math.round(total / qty);
    if (price === '' && total !== '') price = total;
    if (qty === '' && total !== '') qty = 1;
    return [
      cellDate_(r.date) || today_(),
      String(r.branch || '').trim(),
      String(r.store || '').trim(),
      String(r.item || '').trim(),
      String(r.unit || '').trim(),
      qty,
      price,
      total,
      stamp,
      photoId,
      photoUrl,
      batchId,
      'R' + idx + '-' + Math.floor(Math.random() * 9000 + 1000)
    ];
  });

  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  var sh;
  try {
    sh = sheet_();
    var start = Math.max(sh.getLastRow() + 1, 2);
    sh.getRange(start, 1, rows.length, HEADERS.length).setValues(rows);
    sh.getRange(start, COL.date, rows.length, 1).setNumberFormat('@');
    sh.getRange(start, COL.qty, rows.length, 3).setNumberFormat('#,##0');
  } finally {
    lock.releaseLock();
  }

  return {
    ok: true,
    saved: rows.length,
    batchId: batchId,
    photoId: photoId,
    photoUrl: photoUrl,
    firstRow: Math.max(sh.getLastRow() - rows.length + 1, 2)
  };
}

function savePhoto_(photo) {
  var b64 = String(photo.base64 || '').replace(/^data:[^,]*,/, '');
  if (!b64) return { ok: false, code: 'photo', error: '사진 내용이 비어 있습니다.' };
  if (b64.length > CONFIG.MAX_PHOTO_BASE64) return { ok: false, code: 'photo', error: '사진이 너무 큽니다. 다시 찍어 주세요.' };
  var mime = String(photo.mimeType || 'image/jpeg').toLowerCase();
  var ext = mime.indexOf('png') > -1 ? '.png' : (mime.indexOf('pdf') > -1 ? '.pdf' : '.jpg');
  var name = String(photo.filename || '').trim();
  if (!name) {
    name = '영수증_' + Utilities.formatDate(new Date(), CONFIG.TZ, 'yyyyMMdd_HHmmss') + '_' +
      Math.floor(Math.random() * 9000 + 1000) + ext;
  }
  var folder = setup_().folder;
  var blob = Utilities.newBlob(Utilities.base64Decode(b64), mime, name);
  var file = folder.createFile(blob);
  try { file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW); } catch (e) {}
  return {
    ok: true,
    id: file.getId(),
    url: 'https://drive.google.com/thumbnail?id=' + file.getId() + '&sz=w1600',
    name: name
  };
}

/* ------------------------------------------------------------------- 수정 */

function updateRow_(body) {
  var row = Number(body.row);
  if (!row || row < 2) return { ok: false, code: 'bad-row', error: '수정할 행 번호가 올바르지 않습니다.' };
  var f = body.fields || {};
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var sh = sheet_();
    if (row > sh.getLastRow()) return { ok: false, code: 'bad-row', error: '그 행이 없습니다(이미 지워졌을 수 있습니다).' };
    var map = {
      date: COL.date, branch: COL.branch, store: COL.store, item: COL.item,
      unit: COL.unit, qty: COL.qty, price: COL.price, total: COL.total
    };
    Object.keys(map).forEach(function (k) {
      if (!(k in f)) return;
      var v = f[k];
      if (k === 'date') v = cellDate_(v);
      else if (k === 'qty' || k === 'price' || k === 'total') v = num_(v);
      else v = String(v == null ? '' : v).trim();
      sh.getRange(row, map[k]).setValue(v);
    });
    if ('date' in f) sh.getRange(row, COL.date).setNumberFormat('@');
    if ('qty' in f) sh.getRange(row, COL.qty, 1, 3).setNumberFormat('#,##0');
    var values = sh.getRange(row, 1, 1, HEADERS.length).getValues()[0];
    return {
      ok: true,
      row: {
        row: row,
        date: cellDate_(values[COL.date - 1]),
        branch: String(values[COL.branch - 1] || ''),
        store: String(values[COL.store - 1] || ''),
        item: String(values[COL.item - 1] || ''),
        unit: String(values[COL.unit - 1] || ''),
        qty: num_(values[COL.qty - 1]),
        price: num_(values[COL.price - 1]),
        total: num_(values[COL.total - 1]),
        photoId: String(values[COL.photoId - 1] || ''),
        photoUrl: String(values[COL.photoUrl - 1] || ''),
        batchId: String(values[COL.batchId - 1] || '')
      }
    };
  } finally {
    lock.releaseLock();
  }
}

/* ------------------------------------------------------------------- 삭제 */

function deleteRows_(body) {
  var list = (body.rows || []).map(Number).filter(function (n) { return n >= 2; });
  if (!list.length) return { ok: false, code: 'bad-row', error: '지울 행이 없습니다.' };
  list.sort(function (a, b) { return b - a; });   // 아래에서부터 지워야 위가 안 밀린다

  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  var photoIds = {};
  var deleted = 0;
  var sh;
  try {
    sh = sheet_();
    var last = sh.getLastRow();
    list.forEach(function (r) {
      if (r > last) return;
      String(sh.getRange(r, COL.photoId).getValue() || '').split(',').forEach(function (pid) {
        if (pid) photoIds[pid.trim()] = 1;
      });
      sh.deleteRow(r);
      deleted++;
    });
  } finally {
    lock.releaseLock();
  }

  // 같은 사진을 쓰는 행이 하나도 안 남았으면 사진도 휴지통으로
  var trashed = 0;
  if (deleted) {
    var remain = {};
    readRows_(sh).forEach(function (r) {
      String(r.photoId || '').split(',').forEach(function (pid) { if (pid) remain[pid.trim()] = 1; });
    });
    Object.keys(photoIds).forEach(function (pid) {
      if (remain[pid]) return;
      try { DriveApp.getFileById(pid).setTrashed(true); trashed++; } catch (e) {}
    });
  }
  return { ok: true, deleted: deleted, photosTrashed: trashed };
}

/* --------------------------------------------------- 영수증 인식 (제미나이) */

function readReceipt_(body) {
  var key = prop_(CONFIG.PROP_GEMINI_KEY);
  if (!key) {
    return { ok: false, code: 'no-key', error: '영수증 자동 인식 키가 서버에 없습니다. 관리자에게 알려 주세요.' };
  }
  var base64 = String(body.base64 || '').replace(/^data:[^,]*,/, '');
  var mime = String(body.mimeType || 'image/jpeg').toLowerCase();
  if (!base64) return { ok: false, code: 'no-photo', error: '영수증 사진이 비어 있습니다.' };
  if (base64.length > CONFIG.MAX_PHOTO_BASE64) return { ok: false, code: 'photo', error: '사진이 너무 큽니다. 한 장만 올려 주세요.' };

  var branchList = branches_().join(', ');
  var prompt = [
    '이 사진은 한국 마트·건자재 가게·식당의 영수증, 거래명세표, 카드전표입니다.',
    '사진 한 장에 여러 장이 겹쳐 찍혀 있어도 장마다 빠뜨리지 말고 모든 품목을 읽으세요.',
    '영수증이 여러 장 보이면 장마다 객체를 하나씩 만들어 **배열**로 답하세요. 한 장뿐이면 객체 하나로 답하세요.',
    '거래명세표와 카드결제전표가 함께 있으면 실제 품목만 적고, 카드전표의 합계를 품목으로 따로 적지 마세요.',
    '품목 없는 순수 카드전표만 있으면 상호와 결제금액을 품목 한 줄(품명 "결제금액")로 적으세요.',
    '오늘은 ' + today_() + ' 입니다. 영수증에 날짜가 없으면 오늘 날짜를 쓰세요.',
    '지점명(branch)은 영수증 상호에 아래 지점 이름이 보이면 그 이름 그대로, 아니면 빈 문자열로 두세요.',
    '지점 목록: ' + branchList,
    '상호(store)는 가게 이름입니다. 품명(item)은 영수증에 적힌 이름 그대로.',
    '단위(unit)는 영수증 표기(개·장·포·봉·박스·통·kg 등)를 쓰고, 없으면 "개"로 하세요.',
    '수량(qty)은 숫자만, 단가(price)는 1개 가격, 합계(total)는 그 줄의 금액(부가세 포함) 숫자만 쓰세요.',
    '수량·단가가 없고 총액만 있으면 qty 1, price 는 총액과 같게 하세요.',
    '합계·부가세·받은금액·거스름돈 줄은 품목이 아닙니다.',
    '읽을 수 없는 품목은 넣지 마세요. 품목이 하나도 없으면 items 를 빈 배열로 두세요.',
    '아래 JSON 형식으로만 답하세요. 설명·인사·코드블록 금지.',
    '한 장: {"date":"YYYY-MM-DD","branch":"","store":"","items":[{"item":"품명","unit":"개","qty":1,"price":1000,"total":1000}]}',
    '여러 장: [{"date":"YYYY-MM-DD","branch":"중방점","store":"","items":[...]},{"date":"YYYY-MM-DD","branch":"칠곡점","store":"","items":[...]}]'
  ].join('\n');

  function payload_(thinkOff, maxTokens) {
    var gen = {
      temperature: 0.1,
      maxOutputTokens: maxTokens || CONFIG.GEMINI_MAX_OUTPUT_TOKENS,
      responseMimeType: 'application/json'
    };
    if (thinkOff) gen.thinkingConfig = { thinkingBudget: 0 };
    return {
      contents: [{ parts: [{ text: prompt }, { inline_data: { mime_type: mime, data: base64 } }] }],
      generationConfig: gen
    };
  }

  var tried = [];
  var lastNote = '';
  for (var m = 0; m < CONFIG.GEMINI_MODELS.length; m++) {
    var model = CONFIG.GEMINI_MODELS[m];
    var plans = [{ think: true, max: CONFIG.GEMINI_MAX_OUTPUT_TOKENS }, { think: false, max: CONFIG.GEMINI_MAX_OUTPUT_TOKENS }];
    for (var a = 0; a < plans.length; a++) {
      var url = 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model) +
        ':generateContent?key=' + encodeURIComponent(key);
      var res;
      try {
        res = UrlFetchApp.fetch(url, {
          method: 'post',
          contentType: 'application/json',
          payload: JSON.stringify(payload_(plans[a].think, plans[a].max)),
          muteHttpExceptions: true
        });
      } catch (fe) {
        return { ok: false, code: 'api', error: '구글 AI 서버에 연결하지 못했습니다. 잠시 뒤 다시 시도해 주세요.' };
      }
      var status = res.getResponseCode();
      var text = String(res.getContentText() || '');
      var data = null;
      try { data = JSON.parse(text); } catch (pe) { data = null; }

      if (status === 200 && data) {
        var out = geminiText_(data);
        var finish = geminiFinish_(data);
        if (!out && finish === 'MAX_TOKENS' && plans[a].max < 8192) {
          plans.splice(a + 1, 0, { think: plans[a].think, max: 8192 });
          continue;
        }
        if (!out) return { ok: true, model: model, data: { date: today_(), branch: '', store: '', items: [] }, empty: true };
        return { ok: true, model: model, data: parseReceipt_(out), raw: out };
      }

      var apiMsg = '';
      if (data && data.error) apiMsg = String(data.error.message || data.error.status || '');
      if (status === 400 && /API key not valid/i.test(apiMsg)) {
        return { ok: false, code: 'api', error: '구글 AI 키가 올바르지 않습니다. 관리자가 키를 다시 넣어야 합니다.' };
      }
      if (status === 400 && plans[a].think) {   // thinkingConfig 를 모르는 모델
        lastNote = model + ' 400';
        continue;
      }
      tried.push(model + '(' + status + ')');
      if (status === 404 || status === 429 || status === 503 || status >= 500) {
        lastNote = model + ' ' + status;
        break;
      }
      return { ok: false, code: 'api', error: '영수증을 읽지 못했습니다. (구글 AI 응답 ' + status + (apiMsg ? ' · ' + apiMsg.slice(0, 90) : '') + ')' };
    }
  }
  return {
    ok: false,
    code: 'api',
    error: '구글 AI가 지금 붐벼 영수증을 읽지 못했습니다. 잠시 뒤 다시 시도해 주세요. (' + (tried.join(', ') || lastNote) + ')'
  };
}

function geminiText_(data) {
  var out = [];
  try {
    var cands = (data && data.candidates) || [];
    for (var i = 0; i < cands.length; i++) {
      var parts = (cands[i] && cands[i].content && cands[i].content.parts) || [];
      for (var p = 0; p < parts.length; p++) if (parts[p] && parts[p].text) out.push(String(parts[p].text));
    }
  } catch (e) {}
  return out.join('\n').replace(/```[a-z]*/gi, '').trim();
}

function geminiFinish_(data) {
  try {
    var c = (data && data.candidates && data.candidates[0]) || null;
    return String((c && c.finishReason) || '');
  } catch (e) { return ''; }
}

/** 모델이 준 JSON 글자를 {date, branch, store, items[]} 로 다듬는다. 사진 한 장에 영수증이 여러 장이면 배열로 온다. */
function parseReceipt_(text) {
  var s = String(text || '').trim();
  var obj = null;
  var ai = s.indexOf('['), bi = s.indexOf('{');
  if (ai > -1 && (bi === -1 || ai < bi)) {
    var ae = s.lastIndexOf(']');
    if (ae > ai) { try { obj = JSON.parse(s.slice(ai, ae + 1)); } catch (e1) { obj = null; } }
  }
  if (obj === null && bi > -1) {
    var be = s.lastIndexOf('}');
    if (be > bi) { try { obj = JSON.parse(s.slice(bi, be + 1)); } catch (e2) { obj = null; } }
  }
  if (obj === null) return { date: today_(), branch: '', store: '', items: [], receipts: 0 };

  var blocks = Array.isArray(obj) ? obj : [obj];
  var items = [];
  var first = null;

  blocks.forEach(function (b) {
    if (!b || typeof b !== 'object') return;
    var bStore = String(b.store || b['상호'] || b['가맹점'] || '').trim();
    var bDate = cellDate_(b.date || b['날짜']) || '';
    var bBranch = resolveBranch_(b.branch || b['지점명'], bStore);
    var list = b.items || b['품목'] || b['items_list'] || [];
    if (!first && (list.length || bStore)) first = { date: bDate, branch: bBranch, store: bStore };
    (Array.isArray(list) ? list : []).forEach(function (it) {
      if (!it || typeof it !== 'object') return;
      var qty = num_(it.qty != null ? it.qty : it['수량']);
      var total = num_(it.total != null ? it.total : it['합계']);
      var price = num_(it.price != null ? it.price : it['단가']);
      if (total === '' && qty !== '' && price !== '') total = Math.round(qty * price);
      if (price === '' && total !== '') price = (qty !== '' && qty > 1) ? Math.round(total / qty) : total;
      if (qty === '') qty = 1;
      var name = String(it.item || it['품명'] || it['상품명'] || '').trim();
      if (!name && total === '') return;
      items.push({
        item: name || '결제금액',
        unit: normUnit_(it.unit != null ? it.unit : it['단위']),
        qty: qty,
        price: price,
        total: total,
        date: bDate,
        branch: bBranch,
        store: bStore
      });
    });
  });

  first = first || { date: '', branch: '', store: '' };
  return {
    date: first.date || today_(),
    branch: first.branch || '',
    store: first.store || '',
    items: items,
    receipts: blocks.length
  };
}

/** 영수증에 적힌 지점 이름을 지점 목록에 맞춰 준다. */
function resolveBranch_(branchRaw, storeName) {
  var branches = branches_();
  var branch = String(branchRaw || '').trim();
  var store = String(storeName || '');
  function coreOf(b) { return b.replace(/점$/, ''); }
  if (branch) {
    var exact = branches.filter(function (b) { return b === branch; })[0];
    if (exact) return exact;
    var near = branches.filter(function (b) {
      var core = coreOf(b);
      return core && (branch.indexOf(core) > -1 || store.indexOf(core) > -1);
    })[0];
    if (near) return near;
  }
  var byStore = branches.filter(function (b) {
    var core = coreOf(b);
    return core && core.length > 1 && store.indexOf(core) > -1;
  })[0];
  return byStore || branch;
}

/** 단위 표기 정리 — 영수증에 영어로 적힌 흔한 단위만 한국말로. */
function normUnit_(v) {
  var u = String(v == null ? '' : v).trim();
  if (!u) return '개';
  var map = { EA: '개', EACH: '개', PCS: '개', PC: '개', BOX: '산자', BAG: '봉', SET: '세트', KG: 'kg', G: 'g', L: 'L', ML: 'ml' };
  var up = u.toUpperCase();
  return map[up] || u;
}

/* -------------------------------------------------------------- 개발·검사용 */

/** 편집기에서 한 번 실행: 시트·폴더를 만들고 상태를 기록한다. */
function setupNow() {
  var st = setup_();
  Logger.log(JSON.stringify({
    ok: true,
    sheetId: st.ss.getId(),
    sheetUrl: st.ss.getUrl(),
    folderId: st.folder.getId(),
    gemini: prop_(CONFIG.PROP_GEMINI_KEY) ? 'ready' : 'no-key'
  }));
  return st.ss.getUrl();
}

/** 편집기에서 한 번 실행: 기존 프로젝트가 넘겨 둔 키를 받아 스크립트 속성에 넣는다. */
function adoptKeyFromSheet() {
  var st = setup_();
  var tab = st.ss.getSheetByName('_setup');
  if (!tab) { Logger.log('no _setup tab'); return 'no-tab'; }
  var key = String(tab.getRange(1, 1).getValue() || '').trim();
  if (!key) { Logger.log('empty'); return 'empty'; }
  props_().setProperty(CONFIG.PROP_GEMINI_KEY, key);
  tab.getRange(1, 1).clearContent();
  st.ss.deleteSheet(tab);
  Logger.log('key set len=' + key.length + ' / _setup tab deleted');
  return 'ok';
}

/** 편집기에서 한 번 실행: 어느 모델이 살아 있는지 확인(키만 확인, 영수증 없이). */
function pingModels() {
  var r = readReceipt_({ base64: '', mimeType: 'image/jpeg' });
  Logger.log(JSON.stringify(r));
  return r;
}
