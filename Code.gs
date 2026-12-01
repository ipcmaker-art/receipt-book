/**
 * ============================================================================
 *  제이비지 영수증 장부 — 백엔드 (Google Apps Script)
 * ----------------------------------------------------------------------------
 *  화면: GitHub Pages (index.html)  ·  저장: 구글 시트(사진 파일은 저장하지 않음)
 *  🔐 v8: 비밀번호 로그인 + 세션 토큰. `login`·`ping` 을 뺀 **모든 API 는 토큰이 있어야** 한다.
 *      계정은 같은 스프레드시트의 '직원' 탭(번호=비밀번호 | 권한 | 이름 | 등록일시)에만 있다.
 *
 *  POST { action: ..., token: '...' }
 *    login        {password}         비밀번호 → 세션 토큰 (5회 연속 틀리면 10분 잠금)
 *    logout       {token}            세션 지우기
 *    session/me   {token}            지금 로그인한 사람
 *    ping                            살아 있는지(로그인 없이)
 *    stafflist / savestaff / deletestaff   계정 관리(최고관리자만)
 *    info                     준비 상태(시트·폴더·키) 확인
 *    branches                 지점 목록(가나다순)
 *    branchcounts             지점별 지출내역 건수·금액 (v7 지점 관리)
 *    addbranch    {name}      지점 추가(공백·중복 검사 후 가나다순 정렬)             (v7)
 *    renamebranch {oldName, newName, updateRows}  이름 변경 · updateRows 면 장부 행의 지점명도 일괄 변경 (v7)
 *    deletebranch {name, force}  지점 목록에서만 삭제(지출내역 행은 그대로) · 쓰는 행이 있으면 force 필요 (v7)
 *    readreceipt  {base64,mimeType}   영수증 사진 → 품목 8칸 + 거래시간 추출(제미나이)
 *    save         {rows}              품목 행들만 시트에 저장(사진은 보내지 않는다). 같은 날짜·시간·거래처 중복이면 차단
 *    list         {from,to,branch,store,item}  조회
 *    update       {row, fields}       한 행 수정
 *    delete       {rows:[n,...]}      행 삭제(사진 없음 — 드라이브 손대지 않음)
 *    import       {rows, clear}       엑셀 이관용 대량 적재(중복 검사 없음) · clear:true 면 기존 행을 모두 비우고 적재
 *    syncbranches {names}             지점 탭에 지점명을 합쳐 가나다순으로 정리
 *
 *  ※ v5 장부 열(10칸): 날짜 | 지점명 | 거래처 | 명칭 | 규격 | 단위 | 수량 | 금액 | 합계금액 | 비고
 *     뒤에 영수증시간·등록일시·영수증사진ID·영수증사진URL·묶음ID·행ID 보조 열을 붙인다.
 *  GET  ?action=info|branches|list...  (같은 동작, 읽기 전용 확인용)
 * ========================================================================== */

var CONFIG = {
  SHEET_TITLE: '제이비지_영수증_장부_DB',
  PROP_SHEET_ID: 'RECEIPT_SHEET_ID',
  PROP_GEMINI_KEY: 'GEMINI_API_KEY',
  TAB_ROWS: '영수증내역',
  TAB_BRANCHES: '지점',
  TZ: 'Asia/Seoul',

  /* 🔐 로그인 계정 — 같은 스프레드시트의 '직원' 탭. 화면·공개 저장소에는 어떤 비밀번호도 두지 않는다.
     열: 번호(=비밀번호) | 권한 | 이름 | 등록일시   (작업사진 웹앱과 같은 구조) */
  TAB_STAFF: '직원',
  STAFF_HEADERS: ['번호', '권한', '이름', '등록일시'],
  ROLE_SUPER: '최고관리자',
  ROLE_ADMIN: '관리자',
  ROLE_STAFF: '직원',
  // 비밀번호 정책: 영문(대/소문자)·숫자·특수문자 3종류가 모두 들어가야 한다(4자 이상)
  PASSWORD_MIN: 4,
  PASSWORD_MAX: 40,

  /* 🔒 로그인 잠금 — 같은 비밀번호를 5번 연속 틀리면 10분 동안 막는다(CacheService, 시트·속성은 안 건드린다) */
  LOGIN_MAX_FAILS: 5,
  LOGIN_LOCK_SECONDS: 10 * 60,
  CACHE_LOGIN_FAIL: 'rb_login_fail_',
  CACHE_LOGIN_LOCK: 'rb_login_lock_',
  // 자동 대입 안전장치 — 10분 안에 '없는 비밀번호'로 40번 틀리면 그 뒤 10분은 새 비밀번호 시도를 막는다
  CACHE_LOGIN_MISS: 'rb_login_miss_',
  LOGIN_MISS_FREEZE: 40,

  /* 🔐 세션 — CacheService(6시간, 쓸 때마다 연장) + 스크립트 속성(오래 보관).
     속성은 50개까지만 쓸 수 있어서 세션을 쌓아 두면 '프로젝트 설정'이 잠긴다.
     → 로그인할 때마다 만료된 세션을 지우고, SESSION_PROP_MAX 개를 넘으면 오래된 것부터 지운다. */
  SESSION_PREFIX: 'RB_SESSION_',
  SESSION_CACHE_PREFIX: 'rb_sess_',
  SESSION_CACHE_SECONDS: 6 * 60 * 60,
  SESSION_PROP_MAX: 30,
  SESSION_TTL_DAYS: 180,
  // 앞 모델이 404(없는 모델)·429(한도)·503·5xx(붐빔)면 다음 모델로 넘어간다.
  GEMINI_MODELS: ['gemini-3.5-flash-lite', 'gemini-2.5-flash', 'gemini-flash-latest'],
  GEMINI_MAX_OUTPUT_TOKENS: 4096,
  MAX_PHOTO_BASE64: 8 * 1024 * 1024,
  DEFAULT_BRANCHES: ['본사', '칠곡점', '중방점', '진천점', '성서점', '월성점', '수성점', '중리점', '본리점', '봉무점'],
  SITE_URL: 'https://ipcmaker-art.github.io/receipt-book/'
};

/** 시트 열 순서 — 앞 10칸이 장부 그 자체(사용자 지출내역서 순서 그대로). 뒤는 보조 열(거래시간·관리용).
 *  앞 10칸 순서는 절대 바꾸지 않는다.
 *  영수증사진ID·영수증사진URL 은 옛 장부와 열 자리를 맞추려고 남겨 두기만 하고 항상 빈 값이다(사진 저장 안 함). */
var HEADERS = [
  '날짜', '지점명', '거래처', '명칭', '규격', '단위', '수량', '금액', '합계금액', '비고',
  '영수증시간', '등록일시', '영수증사진ID', '영수증사진URL', '묶음ID', '행ID'
];
var COL = {
  date: 1, branch: 2, store: 3, item: 4, spec: 5, unit: 6, qty: 7, price: 8, total: 9, note: 10,
  time: 11, createdAt: 12, photoId: 13, photoUrl: 14, batchId: 15, rowId: 16
};
var VERSION = 'v8';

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

  // 로그인 없이 되는 것은 이 셋뿐이다.
  if (action === 'login') return login_(body);
  if (action === 'logout') return logout_(body && body.token);
  if (action === 'ping') return { ok: true, version: VERSION, today: today_(), now: nowStamp_(), tz: CONFIG.TZ };

  // 그 밖의 모든 액션은 세션 토큰이 있어야 한다.
  var session = resolveSession_(body && body.token);
  if (!session) return { ok: false, code: 'auth', error: '로그인이 필요합니다. 다시 로그인해 주세요.' };

  try {
    if (action === 'session' || action === 'me' || action === 'getsession') return getSession_(body && body.token);
    if (action === 'info') return info_();
    if (action === 'branches') return { ok: true, branches: branches_() };
    if (action === 'branchcounts') return branchCounts_();
    if (action === 'addbranch') return addBranch_(body);
    if (action === 'renamebranch') return renameBranch_(body);
    if (action === 'deletebranch') return deleteBranch_(body);
    if (action === 'readreceipt' || action === 'receipttext') return readReceipt_(body);
    if (action === 'save') return saveRows_(body);
    if (action === 'list' || action === 'search') return listRows_(body);
    if (action === 'update') return updateRow_(body);
    if (action === 'delete') return deleteRows_(body);
    if (action === 'import' || action === 'importrows') return importRows_(body);
    if (action === 'syncbranches') return { ok: true, branch: ensureBranches_(body.names || []) };
    if (action === 'stafflist' || action === 'liststaff') return listStaff_(session);
    if (action === 'savestaff') return saveStaff_(body, session);
    if (action === 'deletestaff' || action === 'removestaff') return deleteStaff_(body, session);
    return { ok: false, code: 'bad-request', error: '알 수 없는 action: ' + action };
  } catch (err) {
    return { ok: false, code: 'server', error: '처리 중 오류가 났습니다: ' + msg_(err) };
  }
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

/** 시트를 확보한다(없으면 만든다). 사진 폴더는 쓰지 않는다. */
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
  // 머리글 굵게·바탕, 날짜/시간 열은 글자 그대로 — 매번 확인하는 대신 첫 1회만
  if (!prop_('FORMATTED2')) {
    sh.getRange(1, 1, 1, HEADERS.length).setFontWeight('bold').setBackground('#eef2f7').setFontColor('#1c2431');
    sh.getRange(2, 1, sh.getMaxRows() - 1, 1).setNumberFormat('@');
    sh.getRange(2, COL.time, sh.getMaxRows() - 1, 1).setNumberFormat('@');
    sh.setFrozenRows(1);
    sh.setColumnWidth(COL.date, 96);
    sh.setColumnWidth(COL.branch, 88);
    sh.setColumnWidth(COL.store, 170);
    sh.setColumnWidth(COL.item, 190);
    sh.setColumnWidth(COL.spec, 120);
    sh.setColumnWidth(COL.unit, 56);
    sh.setColumnWidth(COL.qty, 62);
    sh.setColumnWidth(COL.price, 92);
    sh.setColumnWidth(COL.total, 100);
    sh.setColumnWidth(COL.note, 170);
    sh.setColumnWidth(COL.time, 92);
    p.setProperty('FORMATTED2', '1');
  }

  // 예전 장부(영수증시간 열 없음) → 9번째에 보조 열을 끼워 넣는다. 앞 8열은 그대로.
  migrateColumns_(sh);

  // 지점 탭
  var bs = ss.getSheetByName(CONFIG.TAB_BRANCHES);
  if (!bs) {
    bs = ss.insertSheet(CONFIG.TAB_BRANCHES);
    bs.getRange(1, 1).setValue('지점명');
    bs.getRange(1, 1).setFontWeight('bold').setBackground('#eef2f7');
    bs.getRange(2, 1, CONFIG.DEFAULT_BRANCHES.length, 1).setValues(CONFIG.DEFAULT_BRANCHES.map(function (b) { return [b]; }));
    bs.setFrozenRows(1);
  }

  return { ss: ss, sheet: sh };
}

function sheet_() { return setup_().sheet; }

/** 머리글을 현재 HEADERS(v5 · 10칸 + 보조 6칸)에 맞춘다.
 *  v4 이하 장부는 앞 8칸 구성이 달라 머리글만 바꿔서는 자료가 어긋난다 → 머리글을 새 순서로 바꾸고
 *  자료는 import(clear:true)로 원본 엑셀에서 다시 적는다. */
function migrateColumns_(sh) {
  var last = sh.getLastColumn();
  var head = last ? sh.getRange(1, 1, 1, last).getValues()[0].map(function (v) { return String(v == null ? '' : v).trim(); }) : [];
  if (head.join('|') === HEADERS.join('|')) return false;
  // 아주 옛 장부(8칸)면 9번째에 영수증시간 열을 끼워 넣는다
  if (head.indexOf('영수증시간') === -1 && head.length >= 8 && head[7] === '합계' && sh.getLastRow() > 1) {
    sh.insertColumnAfter(8);
  }
  sh.getRange(1, 1, 1, HEADERS.length).setValues([HEADERS]);
  sh.getRange(1, 1, 1, HEADERS.length).setFontWeight('bold').setBackground('#eef2f7').setFontColor('#1c2431');
  var wide = { 1: 96, 2: 88, 3: 170, 4: 190, 5: 120, 6: 56, 7: 62, 8: 92, 9: 100, 10: 170, 11: 92 };
  Object.keys(wide).forEach(function (c) { sh.setColumnWidth(Number(c), wide[c]); });
  return true;
}

function info_() {
  var st = setup_();
  var key = prop_(CONFIG.PROP_GEMINI_KEY);
  return {
    ok: true,
    version: VERSION,
    headers: HEADERS,
    sheetId: st.ss.getId(),
    sheetUrl: st.ss.getUrl(),
    sheetTitle: st.ss.getName(),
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
  try {
    var bs = setup_().ss.getSheetByName(CONFIG.TAB_BRANCHES);
    if (bs && bs.getLastRow() > 1) {
      bs.getRange(2, 1, bs.getLastRow() - 1, 1).getValues().forEach(function (r) { add(r[0]); });
    }
  } catch (e) {}
  // 지점 탭이 비어 있으면 기본 목록
  if (!out.length) CONFIG.DEFAULT_BRANCHES.forEach(add);
  out.sort(function (a, b) { return a.localeCompare(b, 'ko'); });
  return out;
}

/**
 * 지점 탭을 주어진 이름 + 기본 지점으로 합쳐 가나다순으로 다시 쓴다.
 * (엑셀 이관·새 지점 등록 때 지점 드롭다운이 자동으로 늘어나게 한다)
 */
function ensureBranches_(names) {
  try {
    var st = setup_();
    var bs = st.ss.getSheetByName(CONFIG.TAB_BRANCHES);
    if (!bs) {
      bs = st.ss.insertSheet(CONFIG.TAB_BRANCHES);
      bs.getRange(1, 1).setValue('지점명').setFontWeight('bold').setBackground('#eef2f7');
      bs.setFrozenRows(1);
    }
    var existing = [];
    if (bs.getLastRow() > 1) {
      existing = bs.getRange(2, 1, bs.getLastRow() - 1, 1).getValues().map(function (r) { return String(r[0] || '').trim(); });
    }
    var all = [], seen = {};
    function add(n) {
      n = String(n || '').trim();
      if (!n || seen[n]) return;
      seen[n] = 1;
      all.push(n);
    }
    existing.forEach(add);
    (names || []).forEach(add);
    // 지점 탭이 비어 있을 때만 기본 목록을 되살린다(지운 지점이 저장 때마다 되살아나지 않게).
    if (!all.length) CONFIG.DEFAULT_BRANCHES.forEach(add);
    all.sort(function (a, b) { return a.localeCompare(b, 'ko'); });
    var before = existing.filter(function (n) { return n; });
    if (before.join('|') === all.join('|')) return { total: all.length, added: 0, url: st.ss.getUrl() };
    if (bs.getLastRow() > 1) bs.getRange(2, 1, bs.getLastRow() - 1, 1).clearContent();
    bs.getRange(2, 1, all.length, 1).setValues(all.map(function (n) { return [n]; }));
    return { total: all.length, added: all.length - before.length, url: st.ss.getUrl() };
  } catch (e) {
    return { total: 0, added: 0, error: msg_(e) };
  }
}

/* ------------------------------------------------------------ 지점 관리 (v7) */

function koSort_(arr) {
  return arr.sort(function (a, b) { return String(a).localeCompare(String(b), 'ko'); });
}

/** 지점 탭을 찾는다(없으면 머리글만 있는 탭을 만든다). */
function branchesSheet_() {
  var st = setup_();
  var bs = st.ss.getSheetByName(CONFIG.TAB_BRANCHES);
  if (!bs) {
    bs = st.ss.insertSheet(CONFIG.TAB_BRANCHES);
    bs.getRange(1, 1).setValue('지점명').setFontWeight('bold').setBackground('#eef2f7');
    bs.setFrozenRows(1);
  }
  return bs;
}

/** 지점 탭의 지점명을 중복 없이 읽는다. */
function readBranchNames_(bs) {
  var out = [], seen = {};
  var last = bs.getLastRow();
  if (last > 1) {
    bs.getRange(2, 1, last - 1, 1).getValues().forEach(function (r) {
      var n = String(r[0] == null ? '' : r[0]).trim();
      if (!n || seen[n]) return;
      seen[n] = 1;
      out.push(n);
    });
  }
  return out;
}

/** 지점 탭을 주어진 목록으로 다시 쓴다(중복 제거 + 가나다순). */
function writeBranchNames_(bs, list) {
  var names = [], seen = {};
  (list || []).forEach(function (v) {
    var n = String(v == null ? '' : v).trim();
    if (!n || seen[n]) return;
    seen[n] = 1;
    names.push(n);
  });
  koSort_(names);
  var last = bs.getLastRow();
  if (last > 1) bs.getRange(2, 1, last - 1, 1).clearContent();
  if (names.length) bs.getRange(2, 1, names.length, 1).setValues(names.map(function (n) { return [n]; }));
  return names;
}

/** 장부(영수증내역)에서 그 지점명을 쓰는 행을 센다. */
function branchUsedRows_(name) {
  var sh = sheet_();
  var last = sh.getLastRow();
  if (last < 2) return 0;
  var values = sh.getRange(2, COL.branch, last - 1, 1).getValues();
  var n = 0;
  for (var i = 0; i < values.length; i++) {
    if (String(values[i][0] == null ? '' : values[i][0]).trim() === name) n++;
  }
  return n;
}

/** 장부(영수증내역)의 지점명 oldName 을 newName 으로 바꾸고 바뀐 행 수를 돌려준다. */
function renameRowsBranch_(oldName, newName) {
  var sh = sheet_();
  var last = sh.getLastRow();
  if (last < 2) return 0;
  var rng = sh.getRange(2, COL.branch, last - 1, 1);
  var values = rng.getValues();
  var n = 0;
  for (var i = 0; i < values.length; i++) {
    if (String(values[i][0] == null ? '' : values[i][0]).trim() === oldName) {
      values[i][0] = newName;
      n++;
    }
  }
  if (n) rng.setValues(values);
  return n;
}

/** 지점별 지출내역 건수·금액 — 지점 관리 탭의 '등록된 내역' 칸. */
function branchCounts_() {
  var all = readRows_(sheet_());
  var counts = {}, sums = {}, total = 0, noBranch = 0, sum = 0;
  all.forEach(function (r) {
    total++;
    if (typeof r.total === 'number') sum += r.total;
    var b = (r.branch || '').trim();
    if (!b) { noBranch++; return; }
    counts[b] = (counts[b] || 0) + 1;
    sums[b] = (sums[b] || 0) + (typeof r.total === 'number' ? r.total : 0);
  });
  return { ok: true, counts: counts, sums: sums, total: total, money: sum, noBranch: noBranch, branches: branches_() };
}

/** 지점 추가 {name} */
function addBranch_(body) {
  var name = String((body && body.name) || '').trim().replace(/\s+/g, ' ');
  if (!name) return { ok: false, code: 'empty', error: '지점명을 적어 주세요.' };
  if (name.length > 30) return { ok: false, code: 'too-long', error: '지점명은 30자까지 됩니다.' };

  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var bs = branchesSheet_();
    var list = readBranchNames_(bs);
    if (list.indexOf(name) > -1) {
      return { ok: false, code: 'duplicate', error: '이미 있는 지점입니다: ' + name, branches: branches_() };
    }
    list.push(name);
    var names = writeBranchNames_(bs, list);
    return { ok: true, name: name, branches: names, total: names.length };
  } finally {
    lock.releaseLock();
  }
}

/** 지점 이름 변경 {oldName, newName, updateRows} */
function renameBranch_(body) {
  body = body || {};
  var oldName = String(body.oldName || '').trim();
  var newName = String(body.newName || '').trim().replace(/\s+/g, ' ');
  var updateRows = !(body.updateRows === false || body.updateRows === 'false' || body.updateRows === '0');
  if (!oldName) return { ok: false, code: 'empty', error: '바꿀 지점을 고르지 않았습니다.' };
  if (!newName) return { ok: false, code: 'empty', error: '새 지점명을 적어 주세요.' };
  if (newName.length > 30) return { ok: false, code: 'too-long', error: '지점명은 30자까지 됩니다.' };
  if (oldName === newName) return { ok: false, code: 'same', error: '지금 이름과 같습니다.' };

  var lock = LockService.getScriptLock();
  lock.waitLock(60000);
  try {
    var bs = branchesSheet_();
    var list = readBranchNames_(bs);
    if (list.indexOf(oldName) === -1) {
      return { ok: false, code: 'not-found', error: '「' + oldName + '」 지점이 목록에 없습니다.', branches: branches_() };
    }
    if (list.indexOf(newName) > -1) {
      return { ok: false, code: 'duplicate', error: '이미 있는 지점명입니다: ' + newName, branches: branches_() };
    }
    var next = list.map(function (n) { return n === oldName ? newName : n; });
    var names = writeBranchNames_(bs, next);
    var updatedRows = 0;
    if (updateRows) updatedRows = renameRowsBranch_(oldName, newName);
    return {
      ok: true,
      oldName: oldName,
      newName: newName,
      updateRows: updateRows,
      updatedRows: updatedRows,
      usedRows: updatedRows,
      branches: names,
      total: names.length
    };
  } finally {
    lock.releaseLock();
  }
}

/** 지점 삭제 {name, force} — 지점 목록에서만 지운다(지출내역 행은 그대로 둔다). */
function deleteBranch_(body) {
  body = body || {};
  var name = String(body.name || '').trim();
  var force = !!(body.force === true || body.force === 'true' || body.force === '1' || body.force === 1);
  if (!name) return { ok: false, code: 'empty', error: '지울 지점을 고르지 않았습니다.' };

  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var bs = branchesSheet_();
    var list = readBranchNames_(bs);
    if (list.indexOf(name) === -1) {
      return { ok: false, code: 'not-found', error: '「' + name + '」 지점이 목록에 없습니다.', branches: branches_() };
    }
    if (list.length <= 1) return { ok: false, code: 'last-one', error: '마지막 지점은 지울 수 없습니다.' };
    var used = branchUsedRows_(name);
    if (used > 0 && !force) {
      return {
        ok: false,
        code: 'in-use',
        usedRows: used,
        error: '「' + name + '」 지점을 쓰는 지출내역이 ' + used + '건 있습니다. 확인 후 다시 눌러 주세요.'
      };
    }
    var names = writeBranchNames_(bs, list.filter(function (n) { return n !== name; }));
    return { ok: true, name: name, usedRows: used, branches: names, total: names.length };
  } finally {
    lock.releaseLock();
  }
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
    if (!item && !store && !date && !String(v[COL.spec - 1] || '').trim()) continue;   // 빈 줄
    rows.push({
      row: i + 2,
      date: date,
      branch: String(v[COL.branch - 1] || '').trim(),
      store: store,
      item: item,
      spec: String(v[COL.spec - 1] || '').trim(),
      unit: String(v[COL.unit - 1] || '').trim(),
      qty: num_(v[COL.qty - 1]),
      price: num_(v[COL.price - 1]),
      total: num_(v[COL.total - 1]),
      note: String(v[COL.note - 1] || '').trim(),
      time: normTime_(v[COL.time - 1]),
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
    if (item && (r.item.indexOf(item) === -1 && r.spec.indexOf(item) === -1 && r.store.indexOf(item) === -1)) return false;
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
  // 직접 입력에서 "그래도 추가"를 누를 때만 force:true 로 온다(이중등록 검사 생략)
  var skipDup = !!body.force;

  // 1) 저장할 값 정리
  var prepared = input.map(function (r) {
    var qty = num_(r.qty);
    var price = num_(r.price);
    var total = num_(r.total);
    if (total === '' && qty !== '' && price !== '') total = Math.round(qty * price);
    if (price === '' && qty !== '' && total !== '') price = Math.round(total / qty);
    if (price === '' && total !== '') price = total;
    if (qty === '' && total !== '') qty = 1;
    return {
      date: cellDate_(r.date) || today_(),
      branch: String(r.branch || '').trim(),
      store: String(r.store || '').trim(),
      item: String(r.item || '').trim(),
      spec: String(r.spec != null ? r.spec : (r['규격'] != null ? r['규격'] : '')).trim(),
      unit: String(r.unit || '').trim(),
      qty: qty,
      price: price,
      total: total,
      note: String(r.note != null ? r.note : (r['비고'] != null ? r['비고'] : '')).trim(),
      time: normTime_(r.time != null ? r.time : (r.receiptTime != null ? r.receiptTime : (r['영수증시간'] != null ? r['영수증시간'] : r['시간'])))
    };
  });

  // 2) 이중등록 확인 — 같은 날짜·거래시간·상호, 시간이 없으면 같은 날짜·지점·상호·총액
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  var dup = null;
  try {
    if (!skipDup) dup = findDuplicate_(prepared);
  } finally {
    lock.releaseLock();
  }
  if (dup) return duplicateResult_(dup);

  var batchId = 'B' + Utilities.formatDate(new Date(), CONFIG.TZ, 'yyyyMMddHHmmss') +
    '-' + Math.floor(Math.random() * 900 + 100);
  var stamp = nowStamp_();

  var rows = prepared.map(function (r, idx) {
    return [
      r.date,
      r.branch,
      r.store,
      r.item,
      r.spec,
      r.unit,
      r.qty,
      r.price,
      r.total,
      r.note,
      r.time,
      stamp,
      '',            // 영수증사진ID — 사진을 저장하지 않는다
      '',            // 영수증사진URL — 사진을 저장하지 않는다
      batchId,
      'R' + idx + '-' + Math.floor(Math.random() * 9000 + 1000)
    ];
  });

  var sh;
  lock.waitLock(30000);
  try {
    // 저장 직전에 한 번 더 본다
    var dup2 = skipDup ? null : findDuplicate_(prepared);
    if (dup2) return duplicateResult_(dup2);
    sh = sheet_();
    var start = Math.max(sh.getLastRow() + 1, 2);
    sh.getRange(start, 1, rows.length, HEADERS.length).setValues(rows);
    sh.getRange(start, COL.date, rows.length, 1).setNumberFormat('@');
    sh.getRange(start, COL.time, rows.length, 1).setNumberFormat('@');
    sh.getRange(start, COL.qty, rows.length, 3).setNumberFormat('#,##0');
    ensureBranches_(prepared.map(function (r) { return r.branch; }));
  } finally {
    lock.releaseLock();
  }

  return {
    ok: true,
    saved: rows.length,
    batchId: batchId,
    firstRow: Math.max(sh.getLastRow() - rows.length + 1, 2)
  };
}

/**
 * 엑셀 이관용 대량 적재. 중복 검사를 하지 않고 받은 순서 그대로 적는다.
 *  - clear:true 면 기존 데이터 행을 모두 비우고 새로 적는다(머리글은 남긴다).
 *  - 지점 탭에는 들어온 지점명을 모두 등록한다.
 */
function importRows_(body) {
  var input = body.rows || [];
  if (!input.length) return { ok: false, code: 'empty', error: '가져올 행이 없습니다.' };

  var lock = LockService.getScriptLock();
  lock.waitLock(60000);
  try {
    var st = setup_();
    var sh = st.sheet;
    var cleared = 0;
    if (body.clear) {
      var last = sh.getLastRow();
      if (last > 1) {
        sh.getRange(2, 1, last - 1, HEADERS.length).clearContent();
        cleared = last - 1;
      }
    }

    var batchId = 'I' + Utilities.formatDate(new Date(), CONFIG.TZ, 'yyyyMMddHHmmss') +
      '-' + Math.floor(Math.random() * 900 + 100);
    var stamp = nowStamp_();
    var sum = 0;
    var branches = [];
    var values = input.map(function (r, idx) {
      var qty = num_(r.qty);
      var price = num_(r.price);
      var total = num_(r.total);
      if (total === '' && qty !== '' && price !== '') total = Math.round(qty * price);
      if (price === '' && total !== '') price = total;
      if (qty === '') qty = 1;
      if (typeof total === 'number') sum += total;
      var branch = String(r.branch || '').trim();
      if (branch && branches.indexOf(branch) === -1) branches.push(branch);
      return [
        cellDate_(r.date) || today_(),
        branch,
        String(r.store || '').trim(),
        String(r.item || '').trim(),
        String(r.spec != null ? r.spec : '').trim(),
        String(r.unit || '').trim(),
        qty, price, total,
        String(r.note != null ? r.note : '').trim(),
        normTime_(r.time),
        stamp,
        '', '',
        batchId,
        'I' + idx + '-' + Math.floor(Math.random() * 9000 + 1000)
      ];
    });

    var start = Math.max(sh.getLastRow() + 1, 2);
    for (var i = 0; i < values.length; i += 1000) {
      var part = values.slice(i, i + 1000);
      sh.getRange(start + i, 1, part.length, HEADERS.length).setValues(part);
    }
    var n = values.length;
    sh.getRange(start, COL.date, n, 1).setNumberFormat('@');
    sh.getRange(start, COL.time, n, 1).setNumberFormat('@');
    sh.getRange(start, COL.qty, n, 3).setNumberFormat('#,##0');

    var br = ensureBranches_(branches);
    return {
      ok: true,
      saved: n,
      cleared: cleared,
      total: sum,
      rows: sh.getLastRow() - 1,
      branches: br,
      batchId: batchId
    };
  } finally {
    lock.releaseLock();
  }
}

/** 중복 판정 결과를 사용자에게 보여 줄 모양으로 만든다. */
function duplicateResult_(dup) {
  var who = dup.store || '상호없음';
  var when = dup.time ? (dup.date + ' ' + dup.time) : dup.date;
  var where = dup.time ? who : ((dup.branch || '지점없음') + ' · ' + who + (dup.total !== '' ? ' · 합계 ' + dup.total + '원' : ''));
  return {
    ok: false,
    code: 'duplicate',
    error: '이미 등록된 영수증입니다. (' + when + ' · ' + where + ')',
    duplicate: dup
  };
}

/**
 * 이중등록 찾기. 저장할 행들을 영수증 묶음으로 묶어서 이미 장부에 있는지 본다.
 *  - 거래시간이 있으면: 같은 날짜 + 같은 시간 + 같은 상호 → 중복
 *  - 시간이 없으면   : 같은 날짜 + 같은 지점 + 같은 상호 + 같은 총합계금액 → 중복
 */
function findDuplicate_(prepared) {
  var existing = readRows_(sheet_());
  var byTime = {};
  var byDayStore = {};
  for (var i = 0; i < existing.length; i++) {
    var e = existing[i];
    if (e.time) {
      var kt = e.date + '|' + e.time + '|' + e.store;
      byTime[kt] = (byTime[kt] || 0) + 1;
    } else {
      var kn = e.date + '|' + e.branch + '|' + e.store;
      if (!byDayStore[kn]) byDayStore[kn] = { count: 0, sum: 0 };
      byDayStore[kn].count++;
      byDayStore[kn].sum += (typeof e.total === 'number' ? e.total : 0);
    }
  }

  // 장부에 들어갈 묶음(같은 영수증) 단위로 합산
  var groups = [];
  var index = {};
  prepared.forEach(function (r) {
    var key = r.time
      ? ('T|' + r.date + '|' + r.time + '|' + r.store)
      : ('N|' + r.date + '|' + r.branch + '|' + r.store);
    if (!index[key]) {
      index[key] = { date: r.date, time: r.time, branch: r.branch, store: r.store, total: 0, count: 0 };
      groups.push(index[key]);
    }
    index[key].count++;
    index[key].total += (typeof r.total === 'number' ? r.total : 0);
  });

  for (var gi = 0; gi < groups.length; gi++) {
    var g = groups[gi];
    if (g.time) {
      if (byTime[g.date + '|' + g.time + '|' + g.store]) return g;
    } else {
      var ex = byDayStore[g.date + '|' + g.branch + '|' + g.store];
      if (ex && ex.sum === g.total) return g;
    }
  }
  return null;
}

/** 거래시간 표기를 HH:MM:SS 로 다듬는다. 읽을 수 없으면 빈 문자열. */
function normTime_(v) {
  if (v === null || v === undefined) return '';
  if (Object.prototype.toString.call(v) === '[object Date]') {
    return Utilities.formatDate(v, CONFIG.TZ, 'HH:mm:ss');
  }
  var s = String(v).trim();
  if (!s) return '';
  if (/^\d{1,2}:\d{2}(:\d{2})?$/.test(s)) {
    var p = s.split(':');
    var h0 = Number(p[0]), m0 = Number(p[1]), s0 = p[2] ? Number(p[2]) : 0;
    if (h0 > 23 || m0 > 59 || s0 > 59) return '';
    return pad2_(h0) + ':' + pad2_(m0) + ':' + pad2_(s0);
  }
  var digits = s.replace(/[^\d]/g, '');
  if (!digits) return '';
  var h, m, sec;
  if (digits.length === 6) { h = Number(digits.slice(0, 2)); m = Number(digits.slice(2, 4)); sec = Number(digits.slice(4, 6)); }
  else if (digits.length === 4) { h = Number(digits.slice(0, 2)); m = Number(digits.slice(2, 4)); sec = 0; }
  else if (digits.length === 5) { h = Number(digits.slice(0, 1)); m = Number(digits.slice(1, 3)); sec = Number(digits.slice(3, 5)); }
  else if (digits.length === 3) { h = Number(digits.slice(0, 1)); m = Number(digits.slice(1, 3)); sec = 0; }
  else return '';
  if (!isFinite(h) || !isFinite(m) || !isFinite(sec)) return '';
  if (h > 23 || m > 59 || sec > 59) return '';
  return pad2_(h) + ':' + pad2_(m) + ':' + pad2_(sec);
}
function pad2_(n) { return ('0' + n).slice(-2); }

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
      date: COL.date, branch: COL.branch, store: COL.store, item: COL.item, spec: COL.spec,
      unit: COL.unit, qty: COL.qty, price: COL.price, total: COL.total, note: COL.note, time: COL.time
    };
    Object.keys(map).forEach(function (k) {
      if (!(k in f)) return;
      var v = f[k];
      if (k === 'date') v = cellDate_(v);
      else if (k === 'time') v = normTime_(v);
      else if (k === 'qty' || k === 'price' || k === 'total') v = num_(v);
      else v = String(v == null ? '' : v).trim();
      sh.getRange(row, map[k]).setValue(v);
    });
    if ('date' in f) sh.getRange(row, COL.date).setNumberFormat('@');
    if ('time' in f) sh.getRange(row, COL.time).setNumberFormat('@');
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
        spec: String(values[COL.spec - 1] || ''),
        unit: String(values[COL.unit - 1] || ''),
        qty: num_(values[COL.qty - 1]),
        price: num_(values[COL.price - 1]),
        total: num_(values[COL.total - 1]),
        note: String(values[COL.note - 1] || ''),
        time: normTime_(values[COL.time - 1]),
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
  var deleted = 0;
  try {
    var sh = sheet_();
    var last = sh.getLastRow();
    list.forEach(function (r) {
      if (r > last) return;
      sh.deleteRow(r);
      deleted++;
    });
  } finally {
    lock.releaseLock();
  }
  return { ok: true, deleted: deleted };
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
    '거래 시간(time)은 영수증·전표에 찍힌 시각을 24시간제 "HH:MM:SS"로 쓰세요. 초가 없으면 "HH:MM:00", 시간이 아예 없으면 빈 문자열로 두세요.',
    '사진 한 장에 영수증이 여러 장이면 장마다 각자의 거래 시간을 따로 읽으세요.',
    '지점명(branch)은 영수증 상호에 아래 지점 이름이 보이면 그 이름 그대로, 아니면 빈 문자열로 두세요.',
    '지점 목록: ' + branchList,
    '거래처(store)는 가게 이름입니다. 명칭(item)은 품명 — 영수증에 적힌 이름 그대로.',
    '규격(spec)은 품명 옆·아래에 적힌 규격·사이즈·차수·모델명이 있으면 그대로, 없으면 빈 문자열로 두세요.',
    '단위(unit)는 영수증 표기(개·장·포·봉·박스·통·kg 등)를 쓰고, 없으면 "개"로 하세요.',
    '수량(qty)은 숫자만, 금액(price)은 1개 가격, 합계금액(total)은 그 줄의 금액(부가세 포함) 숫자만 쓰세요.',
    '수량·금액이 없고 총액만 있으면 qty 1, price 는 총액과 같게 하세요.',
    '비고(note)는 영수증에 따로 적힌 메모가 있을 때만 쓰고, 없으면 빈 문자열로 두세요.',
    '합계·부가세·받은금액·거스름돈 줄은 품목이 아닙니다.',
    '읽을 수 없는 품목은 넣지 마세요. 품목이 하나도 없으면 items 를 빈 배열로 두세요.',
    '아래 JSON 형식으로만 답하세요. 설명·인사·코드블록 금지.',
    '한 장: {"date":"YYYY-MM-DD","time":"HH:MM:SS","branch":"","store":"","items":[{"item":"명칭","spec":"규격","unit":"개","qty":1,"price":1000,"total":1000,"note":""}]}',
    '여러 장: [{"date":"YYYY-MM-DD","time":"14:32:00","branch":"중방점","store":"","items":[...]},{"date":"YYYY-MM-DD","time":"15:10:00","branch":"칠곡점","store":"","items":[...]}]'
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
        if (!out) return { ok: true, model: model, data: { date: today_(), time: '', branch: '', store: '', items: [] }, empty: true };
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
  if (obj === null) return { date: today_(), time: '', branch: '', store: '', items: [], receipts: 0 };

  var blocks = Array.isArray(obj) ? obj : [obj];
  var items = [];
  var first = null;

  blocks.forEach(function (b) {
    if (!b || typeof b !== 'object') return;
    var bStore = String(b.store || b['상호'] || b['가맹점'] || '').trim();
    var bDate = cellDate_(b.date || b['날짜']) || '';
    var bTime = normTime_(b.time != null ? b.time : (b.receiptTime != null ? b.receiptTime : (b['시간'] != null ? b['시간'] : b['거래시간'])));
    var bBranch = resolveBranch_(b.branch || b['지점명'], bStore);
    var list = b.items || b['품목'] || b['items_list'] || [];
    if (!first && (list.length || bStore)) first = { date: bDate, time: bTime, branch: bBranch, store: bStore };
    (Array.isArray(list) ? list : []).forEach(function (it) {
      if (!it || typeof it !== 'object') return;
      var qty = num_(it.qty != null ? it.qty : it['수량']);
      var total = num_(it.total != null ? it.total : it['합계']);
      var price = num_(it.price != null ? it.price : it['단가']);
      if (total === '' && qty !== '' && price !== '') total = Math.round(qty * price);
      if (price === '' && total !== '') price = (qty !== '' && qty > 1) ? Math.round(total / qty) : total;
      if (qty === '') qty = 1;
      var name = String(it.item || it['명칭'] || it['품명'] || it['상품명'] || '').trim();
      var spec = String(it.spec != null ? it.spec : (it['규격'] != null ? it['규격'] : '')).trim();
      var note = String(it.note != null ? it.note : (it['비고'] != null ? it['비고'] : '')).trim();
      if (!name && !spec && total === '') return;
      items.push({
        item: name,
        spec: spec,
        unit: normUnit_(it.unit != null ? it.unit : it['단위']),
        qty: qty,
        price: price,
        total: total,
        note: note,
        date: bDate,
        time: bTime,
        branch: bBranch,
        store: bStore
      });
    });
  });

  first = first || { date: '', time: '', branch: '', store: '' };
  return {
    date: first.date || today_(),
    time: first.time || '',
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

/* ====================================================================
 * 🔐 로그인 · 세션 · 계정 (v8)
 * --------------------------------------------------------------------
 *  직원 탭: 번호(=비밀번호) | 권한 | 이름 | 등록일시
 *   - 비밀번호는 이 탭에만 있다. 화면(index.html)과 공개 저장소에는 없다.
 *   - 로그인하면 서버가 세션 토큰을 만들어 주고, 그 토큰으로만 API 를 부를 수 있다.
 *   - 5번 연속 틀리면 10분 잠금(CacheService). 성공하면 바로 지운다.
 * ================================================================== */

/** 직원 탭을 찾거나 만든다(같은 스프레드시트). */
function getStaffSheet_() {
  var st = setup_();
  var ss = st.ss;
  var sh = ss.getSheetByName(CONFIG.TAB_STAFF);
  if (!sh) sh = ss.insertSheet(CONFIG.TAB_STAFF);
  return ensureStaffSheet_(sh);
}

/** 직원 탭의 머리글·서식을 맞춘다. 계정은 시트에 직접 넣는다 — 코드에 두지 않는다. */
function ensureStaffSheet_(sh) {
  var width = CONFIG.STAFF_HEADERS.length;
  if (sh.getMaxColumns() < width) sh.insertColumnsAfter(sh.getMaxColumns(), width - sh.getMaxColumns());
  var isNew = sh.getLastRow() === 0;
  var head = isNew ? [] : sh.getRange(1, 1, 1, width).getDisplayValues()[0];
  if (isNew || String(head[0] || '').trim() !== CONFIG.STAFF_HEADERS[0]) {
    sh.getRange(1, 1, 1, width).setValues([CONFIG.STAFF_HEADERS]);
    sh.getRange(1, 1, 1, width)
      .setFontWeight('bold').setBackground('#173a5e').setFontColor('#ffffff')
      .setHorizontalAlignment('center');
    sh.setFrozenRows(1);
    sh.setColumnWidth(1, 150);
    sh.setColumnWidth(2, 100);
    sh.setColumnWidth(3, 140);
    sh.setColumnWidth(4, 150);
  }
  // 비밀번호 앞자리 0 이나 숫자가 숫자 서식으로 바뀌지 않게 글자로 둔다(처음 만들 때 한 번만)
  if (isNew) {
    sh.getRange(2, 1, Math.max(1, sh.getMaxRows() - 1), 1).setNumberFormat('@');
    sh.getRange(2, 4, Math.max(1, sh.getMaxRows() - 1), 1).setNumberFormat('@');
  }
  return sh;
}

/** 직원 탭 → [{ row, pw, role, name, createdAt }] */
function readStaffRows_(shOpt) {
  var sh = shOpt || getStaffSheet_();
  var out = [];
  var last = sh.getLastRow();
  if (last < 2) return out;
  var values = sh.getRange(2, 1, last - 1, CONFIG.STAFF_HEADERS.length).getDisplayValues();
  for (var i = 0; i < values.length; i++) {
    var pw = String(values[i][0] == null ? '' : values[i][0]).trim();
    var name = String(values[i][2] == null ? '' : values[i][2]).trim();
    if (!pw && !name) continue;
    out.push({
      row: i + 2,
      pw: pw,
      role: normalizeRole_(values[i][1]) || CONFIG.ROLE_STAFF,
      name: name,
      createdAt: String(values[i][3] || '')
    });
  }
  return out;
}

function normalizeRole_(v) {
  var s = String(v == null ? '' : v).trim();
  if (!s) return '';
  if (s === CONFIG.ROLE_SUPER) return CONFIG.ROLE_SUPER;
  if (s === CONFIG.ROLE_ADMIN || s.toLowerCase() === 'admin') return CONFIG.ROLE_ADMIN;
  if (s === CONFIG.ROLE_STAFF || s.toLowerCase() === 'staff') return CONFIG.ROLE_STAFF;
  return '';
}

/** 권한 단계 — 최고관리자 3 · 관리자 2 · 직원 1 */
function roleLevel_(role) {
  var r = String(role == null ? '' : role).trim();
  if (r === CONFIG.ROLE_SUPER) return 3;
  if (r === CONFIG.ROLE_ADMIN) return 2;
  return 1;
}

/**
 * 비밀번호 정책 — 영문(대/소문자)·숫자·특수문자 3종류가 모두 들어간 4자 이상.
 * 통과하면 '', 아니면 화면에 그대로 보여 줄 안내문.
 * (처음 넣어 둔 계정은 이 검사를 거치지 않는다 — 로그인은 적힌 비밀번호를 그대로 대조한다)
 */
function passwordPolicy_(pw) {
  var s = String(pw == null ? '' : pw).trim();
  if (!s) return '비밀번호를 넣어 주세요.';
  if (s.length < CONFIG.PASSWORD_MIN) return '비밀번호는 4자 이상으로 넣어 주세요.';
  if (s.length > CONFIG.PASSWORD_MAX) return '비밀번호는 ' + CONFIG.PASSWORD_MAX + '자까지 됩니다.';
  if (/\s/.test(s)) return '비밀번호에는 빈칸을 넣을 수 없습니다.';
  if (!/[A-Za-z]/.test(s)) return '비밀번호에 영문자를 넣어 주세요. (영문·숫자·특수문자 3가지가 모두 필요합니다)';
  if (!/[0-9]/.test(s)) return '비밀번호에 숫자를 넣어 주세요. (영문·숫자·특수문자 3가지가 모두 필요합니다)';
  if (!/[^A-Za-z0-9]/.test(s)) return '비밀번호에 특수문자(!@#$ 등)를 넣어 주세요. (영문·숫자·특수문자 3가지가 모두 필요합니다)';
  return '';
}

/* ------------------------------------------- 🔒 로그인 잠금 (CacheService) */

function loginLockKey_(pw) { return String(pw == null ? '' : pw).trim().toLowerCase(); }

/** 잠겨 있으면 남은 시간(ms), 아니면 null */
function loginLockRemaining_(pw) {
  try {
    var until = Number(CacheService.getScriptCache().get(CONFIG.CACHE_LOGIN_LOCK + loginLockKey_(pw))) || 0;
    var left = until - (new Date()).getTime();
    return left > 0 ? left : null;
  } catch (ignore) { return null; }
}

/** 실패 1번 — 5번째면 잠그고, 아니면 남은 횟수를 돌려준다. */
function loginFailStep_(pw) {
  var key = loginLockKey_(pw);
  if (!key) return { locked: false, left: 0 };
  try {
    var cache = CacheService.getScriptCache();
    var fails = (Number(cache.get(CONFIG.CACHE_LOGIN_FAIL + key)) || 0) + 1;
    if (fails >= CONFIG.LOGIN_MAX_FAILS) {
      cache.put(CONFIG.CACHE_LOGIN_LOCK + key,
        String((new Date()).getTime() + CONFIG.LOGIN_LOCK_SECONDS * 1000), CONFIG.LOGIN_LOCK_SECONDS);
      cache.remove(CONFIG.CACHE_LOGIN_FAIL + key);
      return { locked: true, left: CONFIG.LOGIN_LOCK_SECONDS * 1000, fails: fails };
    }
    cache.put(CONFIG.CACHE_LOGIN_FAIL + key, String(fails), CONFIG.LOGIN_LOCK_SECONDS);
    return { locked: false, left: 0, fails: fails, remain: CONFIG.LOGIN_MAX_FAILS - fails };
  } catch (ignore) { return { locked: false, left: 0 }; }
}

function loginFailClear_(pw) {
  var key = loginLockKey_(pw);
  if (!key) return;
  try {
    var cache = CacheService.getScriptCache();
    cache.remove(CONFIG.CACHE_LOGIN_FAIL + key);
    cache.remove(CONFIG.CACHE_LOGIN_LOCK + key);
  } catch (ignore) {}
}

function loginMissCount_() {
  try { return Number(CacheService.getScriptCache().get(CONFIG.CACHE_LOGIN_MISS)) || 0; } catch (ignore) { return 0; }
}

function loginMissStep_() {
  try {
    var cache = CacheService.getScriptCache();
    var n = loginMissCount_() + 1;
    cache.put(CONFIG.CACHE_LOGIN_MISS, String(n), CONFIG.LOGIN_LOCK_SECONDS);
    return n;
  } catch (ignore) { return 0; }
}

function loginLockMessage_(msLeft) {
  var secs = Math.max(1, Math.ceil((Number(msLeft) || 0) / 1000));
  var mins = Math.ceil(secs / 60);
  var when = mins >= 2 ? mins + '분' : secs + '초';
  return '비밀번호를 ' + CONFIG.LOGIN_MAX_FAILS + '번 연속 틀려 ' + (CONFIG.LOGIN_LOCK_SECONDS / 60) +
    '분 동안 잠겼습니다. ' + when + ' 뒤에 다시 시도해 주세요.';
}

/* ------------------------------------------------------------ 로그인/세션 */

/**
 * 로그인 {password} → 세션 토큰
 *  · 직원 탭에 적힌 비밀번호와 **대소문자까지 같은지** 본다(앞뒤 빈칸만 지운다).
 *  · 같은 비밀번호를 5번 연속 틀리면 10분 잠금.
 */
function login_(body) {
  try {
    body = body || {};
    var raw = body.password != null ? body.password
      : (body.pin != null ? body.pin : (body.no != null ? body.no : ''));
    var pw = String(raw == null ? '' : raw).trim();

    var locked = loginLockRemaining_(pw);
    if (locked) return { ok: false, code: 'locked', error: loginLockMessage_(locked) };

    if (!pw) {
      var bad = loginFailStep_(pw);
      if (bad.locked) return { ok: false, code: 'locked', error: loginLockMessage_(bad.left) };
      return { ok: false, code: 'empty', error: '비밀번호를 입력해 주세요.' };
    }

    var rows = readStaffRows_();
    if (!rows.length) {
      return { ok: false, code: 'no-staff', error: '등록된 계정이 없습니다. 관리자에게 문의해 주세요.' };
    }

    var hit = null;
    for (var i = 0; i < rows.length; i++) {
      if (rows[i].pw === pw) { hit = rows[i]; break; }
    }

    if (!hit) {
      // 자동 대입 안전장치 — 모르는 비밀번호를 10분에 너무 많이 넣으면 잠간 쉬게 한다
      if (loginMissCount_() >= CONFIG.LOGIN_MISS_FREEZE) {
        return { ok: false, code: 'locked', error: '비밀번호를 너무 여러 번 넣었습니다. 잠시 뒤에 다시 시도해 주세요.' };
      }
      var step = loginFailStep_(pw);
      loginMissStep_();
      if (step.locked) return { ok: false, code: 'locked', error: loginLockMessage_(step.left) };
      return {
        ok: false,
        code: 'wrong',
        error: '비밀번호가 맞지 않습니다. 관리자에게 문의해 주세요.' +
          (step.remain ? ' (' + step.remain + '번 더 틀리면 10분 잠깁니다)' : '')
      };
    }

    var session = createSession_({ name: hit.name, role: hit.role });
    loginFailClear_(pw);
    return session;
  } catch (err) {
    return { ok: false, code: 'server', error: '로그인하지 못했습니다: ' + msg_(err) };
  }
}

/** 세션 토큰 만들기 — 스크립트 속성(오래) + CacheService(빠름) 에 둘 다 넣는다. */
function createSession_(who) {
  var props = props_();
  cleanupSessions_(props);
  var token = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
  var now = new Date().getTime();
  var box = {
    name: String(who.name || ''),
    role: String(who.role || CONFIG.ROLE_STAFF),
    created: now,
    exp: now + CONFIG.SESSION_TTL_DAYS * 24 * 60 * 60 * 1000
  };
  var raw = JSON.stringify(box);
  props.setProperty(CONFIG.SESSION_PREFIX + token, raw);
  try {
    CacheService.getScriptCache().put(CONFIG.SESSION_CACHE_PREFIX + token, raw, CONFIG.SESSION_CACHE_SECONDS);
  } catch (ignore) {}
  return { ok: true, token: token, name: box.name, role: box.role, expiresAt: 0 };
}

/**
 * 오래된 세션 정리 — 속성 50개 제한에 걸리지 않게 한다.
 *  · 만료(exp)가 지난 세션은 지운다.  · 그래도 SESSION_PROP_MAX 개를 넘으면 만든 지 오래된 것부터 지운다.
 */
function cleanupSessions_(props) {
  try {
    var all = props.getProperties() || {};
    var now = new Date().getTime();
    var live = [];
    Object.keys(all).forEach(function (key) {
      if (key.indexOf(CONFIG.SESSION_PREFIX) !== 0) return;
      var box = null;
      try { box = JSON.parse(all[key]); } catch (ignore) { box = null; }
      if (!box) { try { props.deleteProperty(key); } catch (ignore) {} return; }
      var exp = Number(box.exp) || 0;
      if (exp > 0 && exp <= now) { try { props.deleteProperty(key); } catch (ignore) {} return; }
      live.push({ key: key, created: Number(box.created) || 0 });
    });
    if (live.length >= CONFIG.SESSION_PROP_MAX) {
      live.sort(function (a, b) { return a.created - b.created; });
      var drop = live.length - CONFIG.SESSION_PROP_MAX + 1;
      for (var i = 0; i < drop; i++) {
        try { props.deleteProperty(live[i].key); } catch (ignore) {}
        try {
          CacheService.getScriptCache().remove(CONFIG.SESSION_CACHE_PREFIX + live[i].key.slice(CONFIG.SESSION_PREFIX.length));
        } catch (ignore) {}
      }
    }
  } catch (ignore) {}
}

/** 토큰으로 지금 로그인한 사람을 찾는다(없거나 만료면 null). */
function resolveSession_(token) {
  var key = String(token || '').trim();
  if (!key) return null;
  var cacheKey = CONFIG.SESSION_CACHE_PREFIX + key;
  // 1) CacheService — 쓸 때마다 6시간 연장
  try {
    var cached = CacheService.getScriptCache().get(cacheKey);
    if (cached) {
      var cbox = null;
      try { cbox = JSON.parse(cached); } catch (ignore) { cbox = null; }
      if (cbox) {
        CacheService.getScriptCache().put(cacheKey, cached, CONFIG.SESSION_CACHE_SECONDS);
        return { name: String(cbox.name || ''), role: String(cbox.role || CONFIG.ROLE_STAFF) };
      }
    }
  } catch (ignore) {}
  // 2) 스크립트 속성 — 캐시가 비었을 때(서버 교체·6시간 지남) 다시 채운다
  try {
    var props = props_();
    var raw = props.getProperty(CONFIG.SESSION_PREFIX + key);
    if (!raw) return null;
    var box = null;
    try { box = JSON.parse(raw); } catch (parseErr) { box = null; }
    if (!box) { try { props.deleteProperty(CONFIG.SESSION_PREFIX + key); } catch (ignore) {} return null; }
    var exp = Number(box.exp) || 0;
    if (exp > 0 && exp <= new Date().getTime()) {
      try { props.deleteProperty(CONFIG.SESSION_PREFIX + key); } catch (ignore) {}
      return null;
    }
    try { CacheService.getScriptCache().put(cacheKey, raw, CONFIG.SESSION_CACHE_SECONDS); } catch (ignore) {}
    return { name: String(box.name || ''), role: String(box.role || CONFIG.ROLE_STAFF) };
  } catch (ignore) {
    return null;
  }
}

/** 로그아웃 — 그 토큰을 지운다(토큰이 이미 없어도 성공으로 답한다). */
function logout_(token) {
  var key = String(token || '').trim();
  if (key) {
    try { props_().deleteProperty(CONFIG.SESSION_PREFIX + key); } catch (ignore) {}
    try { CacheService.getScriptCache().remove(CONFIG.SESSION_CACHE_PREFIX + key); } catch (ignore) {}
  }
  return { ok: true };
}

/** 지금 로그인한 사람 */
function getSession_(token) {
  var session = resolveSession_(token);
  if (!session) return { ok: false, code: 'auth', error: '로그인이 필요합니다. 다시 로그인해 주세요.' };
  return { ok: true, name: session.name, role: session.role };
}

/** 권한 검사 — 필요 권한이 없으면 화면에 그대로 돌려줄 오류 객체 */
function requireRole_(session, needRole) {
  if (!session) return { ok: false, code: 'auth', error: '로그인이 필요합니다. 다시 로그인해 주세요.' };
  if (roleLevel_(session.role) < roleLevel_(needRole)) {
    return { ok: false, code: 'forbidden', error: '이 기능은 ' + needRole + '만 쓸 수 있습니다.' };
  }
  return null;
}

/* --------------------------------------------------------- 계정 관리(최고관리자) */

/** 계정 목록 — 비밀번호는 절대 돌려주지 않는다(시트 줄 번호와 이름으로만 구분한다). */
function listStaff_(session) {
  var deny = requireRole_(session, CONFIG.ROLE_SUPER);
  if (deny) return deny;
  var rows = readStaffRows_();
  return {
    ok: true,
    me: session.name,
    staff: rows.map(function (r) {
      return { row: r.row, name: r.name, role: r.role, createdAt: r.createdAt };
    })
  };
}

/**
 * 계정 추가·수정 {password, role, name, row, originalName}
 *  · 새 비밀번호는 영문·숫자·특수문자 3종류를 모두 넣은 4자 이상이어야 한다(서버 검사).
 *  · row(시트 줄) + originalName 을 주면 그 계정을 고친다. 그 줄의 이름이 달라졌으면 엇갈린 요청이므로 거절한다.
 *  · 마지막 최고관리자는 강등할 수 없다.
 */
function saveStaff_(body, session) {
  var deny = requireRole_(session, CONFIG.ROLE_SUPER);
  if (deny) return deny;
  body = body || {};

  var pw = String(body.password != null ? body.password : '').trim();
  var name = String(body.name != null ? body.name : '').trim().replace(/\s+/g, ' ');
  var role = normalizeRole_(body.role);
  var row = Number(body.row) || 0;
  var originalName = String(body.originalName == null ? '' : body.originalName).trim();

  var policyErr = passwordPolicy_(pw);
  if (policyErr) return { ok: false, code: 'password-policy', error: policyErr };
  if (!name) return { ok: false, code: 'empty', error: '이름을 넣어 주세요.' };
  if (name.length > 30) return { ok: false, code: 'too-long', error: '이름은 30자까지 됩니다.' };
  if (!role) return { ok: false, code: 'role', error: "권한은 '최고관리자', '관리자', '직원' 중 하나로 넣어 주세요." };

  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var sh = getStaffSheet_();
    var rows = readStaffRows_(sh);
    var target = null;
    if (row >= 2) {
      for (var i = 0; i < rows.length; i++) { if (rows[i].row === row) { target = rows[i]; break; } }
      if (!target) return { ok: false, code: 'stale', error: '그 계정이 이미 없습니다. 목록을 새로 불러와 주세요.' };
      if (originalName && target.name !== originalName) {
        return { ok: false, code: 'stale', error: '계정 목록이 바뀌었습니다. 목록을 새로 불러와 주세요.' };
      }
    }

    // 비밀번호는 계정마다 하나 — 다른 계정과 겹치면 안 된다.
    for (var j = 0; j < rows.length; j++) {
      if (rows[j].pw !== pw) continue;
      if (target && rows[j].row === target.row) continue;
      return { ok: false, code: 'duplicate', error: '이미 쓰는 비밀번호입니다. 다른 비밀번호로 넣어 주세요.' };
    }

    // 마지막 최고관리자를 직원으로 내리지 못하게 한다
    if (target && target.role === CONFIG.ROLE_SUPER && role !== CONFIG.ROLE_SUPER) {
      var supers = rows.filter(function (r) { return r.role === CONFIG.ROLE_SUPER; }).length;
      if (supers <= 1) return { ok: false, code: 'last-super', error: '마지막 최고관리자는 권한을 내릴 수 없습니다.' };
    }

    if (target) {
      sh.getRange(target.row, 1, 1, 3).setValues([[pw, role, name]]);
      sh.getRange(target.row, 1).setNumberFormat('@');
      return { ok: true, updated: true, row: target.row, name: name, role: role };
    }

    if (sh.getMaxRows() <= sh.getLastRow()) sh.insertRowsAfter(sh.getMaxRows(), 10);
    var newRow = sh.getLastRow() + 1;
    sh.getRange(newRow, 1, 1, 4).setNumberFormat('@');
    sh.getRange(newRow, 1, 1, 4).setValues([[pw, role, name, nowStamp_()]]);
    return { ok: true, added: true, row: newRow, name: name, role: role };
  } finally {
    lock.releaseLock();
  }
}

/** 계정 삭제 {row, name} — 마지막 최고관리자와 내 계정은 지울 수 없다. */
function deleteStaff_(body, session) {
  var deny = requireRole_(session, CONFIG.ROLE_SUPER);
  if (deny) return deny;
  body = body || {};
  var row = Number(body.row) || 0;
  var name = String(body.name == null ? '' : body.name).trim();
  if (row < 2) return { ok: false, code: 'empty', error: '지울 계정을 고르지 않았습니다.' };

  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var sh = getStaffSheet_();
    var rows = readStaffRows_(sh);
    var target = null;
    for (var i = 0; i < rows.length; i++) { if (rows[i].row === row) { target = rows[i]; break; } }
    if (!target) return { ok: false, code: 'stale', error: '그 계정이 이미 없습니다. 목록을 새로 불러와 주세요.' };
    if (name && target.name !== name) return { ok: false, code: 'stale', error: '계정 목록이 바뀌었습니다. 목록을 새로 불러와 주세요.' };
    if (target.name === session.name) {
      return { ok: false, code: 'self', error: '지금 로그인한 내 계정은 지울 수 없습니다.' };
    }
    if (target.role === CONFIG.ROLE_SUPER) {
      var supers = rows.filter(function (r) { return r.role === CONFIG.ROLE_SUPER; }).length;
      if (supers <= 1) return { ok: false, code: 'last-super', error: '마지막 최고관리자는 지울 수 없습니다.' };
    }
    sh.deleteRow(target.row);
    return { ok: true, name: target.name };
  } finally {
    lock.releaseLock();
  }
}

/* -------------------------------------------------------------- 개발·검사용 */

/** 편집기에서 한 번 실행: 시트를 만들고 상태를 기록한다. */
function setupNow() {
  var st = setup_();
  Logger.log(JSON.stringify({
    ok: true,
    sheetId: st.ss.getId(),
    sheetUrl: st.ss.getUrl(),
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
