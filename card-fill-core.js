/* =============================================================================
   card-fill-core.js — 💳 카드사용내역 Q열 자동 채우기 (순수 로직, 화면/DOM 없음)
   -----------------------------------------------------------------------------
   · 카드사에서 내려받은 엑셀: 시트 이름 = 카드 뒷 4자리, 열 = 이용일시 / 이용금액 / 가맹점명 / 취소여부 / 사용내역
   · 영수증 장부(receipts): date(YYYY-MM-DD) · branch(지점명) · store(거래처, 앞 4자리가 카드번호) ·
     item(명칭) · spec(규격) · total(합계금액) · note(비고)
   · 맞춘 결과로 카드 엑셀의 Q열('사용내역')에 '지점명(비고)'를 채운다. 예) 김해점(수산후드배관)
     · 한 카드 건이 두 지점에 걸치면 지점을 모두 넣는다. 예) 상인점(형광등), 월배점(배관)
     · 같은 지점의 비고가 비어 있으면 지점명만. 명칭(item)은 Q열에 쓰지 않는다 — 2026-12-03 지시,
       '지점명(비고)' 괄호 표기·한 카드 두 지점은 2026-12-04 지시

   브라우저에서는 window.CardFill, node 에서는 require('card-fill-core.js') 로 쓴다.
   엑셀 읽기·쓰기는 exceljs 워크북 객체를 받아서만 다룬다(이 파일은 exceljs 를 직접 부르지 않는다).
   ============================================================================= */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CardFill = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var FALLBACK_COLS = { card: 1, date: 4, merchant: 8, amount: 7, cancel: 16, q: 17 };
  var MAX_SUBSET_ROWS = 12;      // 같은 지점 안 '몇 줄 조합' 탐색에 쓰는 최대 줄 수
  var MAX_SUBSET_SIZE = 4;       // 조합 최대 줄 수(합계가 맞는 2~4줄 조합까지)
  var MAX_NOTES_IN_Q = 4;        // Q열에 넣는 비고 최대 개수(넘으면 '외 N')

  /* ------------------------------------------------------------------ 기본값 */
  function pad2(v) { v = String(v); return v.length >= 2 ? v.slice(-2) : ('0' + v); }

  function ymdOf(d) { return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }

  /* 엑셀 셀 값을 글자로 — richText · 수식 결과 · 하이퍼링크까지 */
  function cardText(v) {
    if (v == null) return '';
    var t = typeof v;
    if (t === 'string') return v;
    if (t === 'number' || t === 'boolean') return String(v);
    if (v instanceof Date) return ymdOf(v);
    if (v.richText) {
      var s = '';
      for (var i = 0; i < v.richText.length; i++) s += (v.richText[i] && v.richText[i].text) || '';
      return s;
    }
    if (v.text != null) return String(v.text);
    if (v.result != null) return cardText(v.result);
    if (v.error) return '';
    return String(v);
  }

  /* 금액 → 숫자 (쉼표·원·공백·괄호 음수) */
  function cardNum(v) {
    if (v == null || v === '') return 0;
    if (typeof v === 'number') return isFinite(v) ? v : 0;
    var s = cardText(v).trim();
    if (!s) return 0;
    var neg = /^\(.*\)$/.test(s) || s.indexOf('-') === 0;
    s = s.replace(/[^\d.]/g, '');
    if (!s) return 0;
    var n = Number(s);
    if (!isFinite(n)) return 0;
    return neg ? -n : n;
  }

  /* 날짜 → YYYY-MM-DD ('2026.01.02' · '2026-01-02' · '2026/1/2' · '20260102' · Date) */
  function cardDate(v) {
    if (v == null) return '';
    if (v instanceof Date) return ymdOf(v);
    var s = cardText(v).trim();
    if (!s) return '';
    var m = s.match(/(\d{4})\s*[.\-\/년]\s*(\d{1,2})\s*[.\-\/월]\s*(\d{1,2})/);
    if (m) return m[1] + '-' + pad2(m[2]) + '-' + pad2(m[3]);
    if (/^\d{8}$/.test(s)) return s.slice(0, 4) + '-' + s.slice(4, 6) + '-' + s.slice(6, 8);
    return '';
  }

  /* 시트 이름(또는 카드 셀)에서 카드 뒷 4자리 — '2462' → 2462, 'L074' → 0074 */
  function card4Of(sheetName, cardCell) {
    var d = String(sheetName == null ? '' : sheetName).replace(/[^\d]/g, '');
    if (d.length === 4) return d;
    var head = d.match(/^\d{4}/);
    if (head) return head[0];
    var a = String(cardCell == null ? '' : cardCell).replace(/[^\d]/g, '');
    if (a.length === 4) return a;
    if (a.length === 3) return '0' + a;
    if (a.length > 4) return a.slice(-4);
    return '';
  }

  /* 장부 거래처 앞 4자리 — '2512-보온종합상사' → 2512, '2512' → 2512 */
  function ledCard4(store) {
    var m = String(store == null ? '' : store).match(/^\s*(\d{4})/);
    return m ? m[1] : '';
  }

  /* 매칭용 글자 정리 — (주)·주식회사·㈜·기호·공백을 걷어내고 앞의 카드번호도 뺀다 */
  function normName(s) {
    var t = String(s == null ? '' : s);
    t = t.replace(/^\s*\d{4}\s*[-_:/]?\s*/, '');
    t = t.replace(/\(주\)|주식회사|\(유\)|유한회사|㈜|\(사\)|사단법인|재단법인/g, '');
    t = t.toLowerCase();
    t = t.replace(/[^0-9a-z가-힣]/g, '');
    return t;
  }

  function bigrams(s) {
    var out = {}, i;
    for (i = 0; i < s.length - 1; i++) { var g = s.slice(i, i + 2); out[g] = (out[g] || 0) + 1; }
    if (s.length === 1) out[s] = 1;
    return out;
  }

  /* 0~1 글자 유사도 (포함관계면 높게, 아니면 2글자 묶음 겹침) */
  function nameSim(a, b) {
    var x = normName(a), y = normName(b);
    if (!x || !y) return 0;
    if (x === y) return 1;
    if (x.length >= 2 && y.length >= 2) {
      if (x.indexOf(y) >= 0 || y.indexOf(x) >= 0) return 0.85;
    }
    var bx = bigrams(x), by = bigrams(y), inter = 0, total = 0, k;
    for (k in bx) { total += bx[k]; if (by[k]) inter += Math.min(bx[k], by[k]); }
    for (k in by) total += by[k];
    return total ? (2 * inter) / total : 0;
  }

  /* ------------------------------------------------------- 장부 → (날짜+카드) 묶음 */
  /* rows: [{date, branch, store, item, spec, total, note}] — 서버 list 순서(날짜, id)를 그대로 지킨다 */
  function buildLedgerGroups(rows) {
    var groups = {};
    (rows || []).forEach(function (r) {
      var c4 = ledCard4(r && r.store);
      if (!c4) return;
      var d = cardDate(r.date) || String(r.date || '').slice(0, 10);
      if (!d) return;
      var key = d + '|' + c4;
      var g = groups[key];
      if (!g) g = groups[key] = { key: key, date: d, card4: c4, rows: [] };
      var total = cardNum(r.total);
      g.rows.push({
        date: d,
        card4: c4,
        branch: String(r.branch == null ? '' : r.branch).trim(),
        store: String(r.store == null ? '' : r.store).trim(),
        item: String(r.item == null ? '' : r.item).trim(),
        spec: String(r.spec == null ? '' : r.spec).trim(),
        note: String(r.note == null ? '' : r.note).trim(),
        total: total
      });
    });
    return groups;
  }

  /* ----------------------------------------------------------- 후보 만들기 */
  function rangeIdxs(s, e) { var a = []; for (var i = s; i <= e; i++) a.push(i); return a; }

  function sumOf(rows, idxs) {
    var s = 0;
    for (var i = 0; i < idxs.length; i++) s += rows[idxs[i]].total;
    return s;
  }

  function sameSet(a, b) {
    if (a.length !== b.length) return false;
    for (var i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }

  /* 한 카드 건(금액)에 맞는 장부 줄 묶음 후보
     · 연속 구간(블록 합계·부분합)  · 같은 거래처 묶음  · 같은 지점 안 2~4줄 조합 */
  function candList(rows, used, amount) {
    var out = [], n = rows.length, i, j, s, e, sum;
    if (!amount) return out;
    if (amount < 0) amount = -amount;
    var seen = {};
    function push(idxs, kind) {
      var k = idxs.join(',');
      if (seen[k]) return;
      seen[k] = 1;
      var cand = { idxs: idxs, kind: kind, sum: sumOf(rows, idxs) };
      cand.score = scoreCandidate(rows, cand);
      out.push(cand);
    }

    var hasNeg = false;
    for (i = 0; i < n; i++) if (rows[i].total < 0) { hasNeg = true; break; }

    /* 1) 연속 구간 */
    for (s = 0; s < n; s++) {
      if (used[s] || rows[s].total === 0) continue;
      sum = 0;
      for (e = s; e < n; e++) {
        if (used[e]) break;
        sum += rows[e].total;
        if (sum === amount) { push(rangeIdxs(s, e), 'run'); break; }
        if (!hasNeg && sum > amount) break;
      }
    }

    /* 2) 같은 거래처 묶음(줄이 떨어져 있어도 합이 맞으면) */
    var byStore = {};
    for (i = 0; i < n; i++) {
      if (used[i] || rows[i].total === 0) continue;
      var sk = rows[i].branch + '\u0001' + normName(rows[i].store);
      (byStore[sk] = byStore[sk] || []).push(i);
    }
    Object.keys(byStore).forEach(function (k) {
      var idxs = byStore[k];
      if (idxs.length > 1 && sumOf(rows, idxs) === amount) push(idxs, 'store');
    });

    /* 3) 같은 지점 안 2~4줄 조합 */
    var byBranch = {};
    for (i = 0; i < n; i++) {
      if (used[i] || rows[i].total === 0) continue;
      var bk = rows[i].branch;
      (byBranch[bk] = byBranch[bk] || []).push(i);
    }
    Object.keys(byBranch).forEach(function (bk) {
      var pool = byBranch[bk];
      if (pool.length < 2 || pool.length > MAX_SUBSET_ROWS) return;
      var maxK = Math.min(MAX_SUBSET_SIZE, pool.length);
      for (var k = 2; k <= maxK; k++) {
        combos(rows, pool, k, 0, [], 0, amount, function (idxs) { push(idxs, 'subset'); });
      }
    });

    out.sort(function (a, b) {
      if (b.score !== a.score) return b.score - a.score;
      if (a.idxs.length !== b.idxs.length) return a.idxs.length - b.idxs.length;
      return a.idxs[0] - b.idxs[0];
    });
    return out;
  }

  /* 조합 탐색 — 합이 목표를 넘으면 그 가지는 버린다 */
  function combos(rows, pool, k, start, picked, sum, target, cb) {
    if (picked.length === k) { if (sum === target) cb(picked.slice()); return; }
    for (var i = start; i < pool.length; i++) {
      var v = pool[i];
      var need = k - picked.length;
      if (pool.length - i < need) return;
      var next = sum + rows[v].total;
      if (next > target) continue;
      picked.push(v);
      combos(rows, pool, k, i + 1, picked, next, target, cb);
      picked.pop();
    }
  }

  function scoreCandidate(rows, cand) {
    var itemRows = 0, branches = {}, merchant = '';
    for (var i = 0; i < cand.idxs.length; i++) {
      var r = rows[cand.idxs[i]];
      if (r.item) itemRows++;
      branches[r.branch] = 1;
      merchant += ' ' + r.store + ' ' + r.item + ' ' + r.spec;
    }
    cand.merchantText = merchant;
    var kindScore = cand.kind === 'run' ? 2 : (cand.kind === 'store' ? 1.6 : 0.8);
    var span = cand.idxs.length;
    return kindScore + Math.min(itemRows, 3) * 0.3 + (span <= 8 ? (8 - span) * 0.02 : 0);
  }

  /* 가맹점명 유사도로 후보 고르기 — 금액이 같은 후보가 여럿일 때 */
  function bestCandidate(rows, cands, merchant) {
    if (cands.length === 1) return cands[0];
    var best = cands[0], bestScore = -1;
    for (var i = 0; i < cands.length; i++) {
      var c = cands[i];
      var sim = merchant ? nameSim(merchant, c.merchantText) : 0;
      var sc = sim * 5 + c.score;
      if (sc > bestScore) { bestScore = sc; best = c; }
    }
    return best;
  }

  /* ----------------------------------------------- 한 (날짜+카드) 묶음 배정 */
  /* 확실한 것부터(후보가 하나뿐인 건) 배정하고, 애매한 건은 가맹점명 유사도로 고른다.
     이미 쓴 장부 줄은 다시 쓰지 않는다(1:1). */
  function assignGroup(rows, txns) {
    var used = new Array(rows.length);
    var left = txns.slice();
    var out = [], unmatched = [], guard = 0;
    while (left.length && guard++ < 5000) {
      var info = left.map(function (t) { return { t: t, c: candList(rows, used, t.amount) }; });
      var keep = [];
      info.forEach(function (o) {
        if (!o.c.length) unmatched.push(o.t);
        else keep.push(o);
      });
      if (!keep.length) break;
      var single = null;
      for (var i = 0; i < keep.length; i++) if (keep[i].c.length === 1) { single = keep[i]; break; }
      var pick = single;
      if (!pick) {
        keep.sort(function (a, b) { return a.c.length - b.c.length; });
        pick = keep[0];
      }
      var ambiguous = pick.c.length > 1;
      var cand = ambiguous ? bestCandidate(rows, pick.c, pick.t.merchant) : pick.c[0];
      for (var k = 0; k < cand.idxs.length; k++) used[cand.idxs[k]] = true;
      out.push({ txn: pick.t, idxs: cand.idxs.slice(), kind: cand.kind, ambiguous: ambiguous });
      left = keep.filter(function (o) { return o.t !== pick.t; }).map(function (o) { return o.t; });
    }
    unmatched.forEach(function (t) { out.push({ txn: t, idxs: [], kind: 'none' }); });
    return out;
  }

  /* ------------------------------------------------------------- Q열 글자 */
  /* '지점명(비고)' — 비고가 비면 '지점명'만.
     · 한 카드 건에 장부 줄이 여럿 묶이면 그 줄들의 지점을 모두 모아(처음 나온 순서)
       지점별로 '지점명(비고1, 비고2)' 를 만들고 ', ' 로 잇는다. 예) 상인점(형광등), 월배점(배관)
     · 같은 지점의 비고는 trim 후 중복 없이 모으고, 같은 날 같은 지점인데 비고가 빈 줄은
       무시한다(그 지점 줄이 모두 비면 비고 없이 지점명만).
     · 지점 한 곳의 비고가 MAX_NOTES_IN_Q 를 넘으면 앞 4개 + '외 N'. (2026-12-04 지시) */
  function qTextFor(rows, idxs) {
    if (!idxs || !idxs.length) return '';
    var order = [], byBranch = {}, i, r, b, note;
    for (i = 0; i < idxs.length; i++) {
      r = rows[idxs[i]];
      if (!r) continue;
      b = String(r.branch == null ? '' : r.branch).trim();
      if (!Object.prototype.hasOwnProperty.call(byBranch, b)) {
        byBranch[b] = { branch: b, notes: [] };
        order.push(b);
      }
      note = String(r.note == null ? '' : r.note).trim();
      if (note && byBranch[b].notes.indexOf(note) < 0) byBranch[b].notes.push(note);
    }
    var parts = [];
    order.forEach(function (k) {
      var g = byBranch[k];
      var notes = g.notes.slice();
      if (notes.length > MAX_NOTES_IN_Q) notes = notes.slice(0, MAX_NOTES_IN_Q).concat(['외 ' + (notes.length - MAX_NOTES_IN_Q)]);
      if (!g.branch) { if (notes.length) parts.push(notes.join(', ')); return; }
      parts.push(notes.length ? g.branch + '(' + notes.join(', ') + ')' : g.branch);
    });
    return parts.join(', ');
  }

  /* ------------------------------------------------------ 카드 엑셀 한 시트 읽기 */
  function findHeader(ws) {
    var maxR = Math.min(ws.rowCount || 0, 15);
    for (var r = 1; r <= maxR; r++) {
      var found = {}, any = false;
      ws.getRow(r).eachCell({ includeEmpty: false }, function (cell, col) {
        var t = cardText(cell.value).replace(/\s+/g, '');
        if (!t) return;
        if (!found.card && t.indexOf('카드') >= 0) { found.card = col; any = true; }
        if (!found.date && (t.indexOf('이용일시') >= 0 || t.indexOf('이용일자') >= 0 || t.indexOf('사용일자') >= 0)) { found.date = col; any = true; }
        if (!found.amount && (t.indexOf('이용금액') >= 0 || t.indexOf('승인금액') >= 0 || t === '금액')) { found.amount = col; any = true; }
        if (!found.merchant && t.indexOf('가맹점') >= 0) { found.merchant = col; any = true; }
        if (!found.cancel && t.indexOf('취소') >= 0) { found.cancel = col; any = true; }
        if (!found.q && (t.indexOf('사용내역') >= 0 || t === '내역' || t === '사용처')) { found.q = col; any = true; }
      });
      if (found.date || found.amount) {
        return { row: r, cols: {
          card: found.card || FALLBACK_COLS.card,
          date: found.date || FALLBACK_COLS.date,
          amount: found.amount || FALLBACK_COLS.amount,
          merchant: found.merchant || FALLBACK_COLS.merchant,
          cancel: found.cancel || FALLBACK_COLS.cancel,
          q: found.q || FALLBACK_COLS.q
        } };
      }
    }
    return null;
  }

  /* 시트에서 카드 사용 건을 뽑는다 — 소계(A·D 비고 G만)·취소(Y)는 건너뛴다 */
  function scanSheet(ws) {
    var hdr = findHeader(ws);
    var fallback = !hdr;
    if (!hdr) hdr = { row: 1, cols: FALLBACK_COLS };
    var cols = hdr.cols;
    var txns = [], skippedCancel = 0, skippedTotal = 0, card4 = '', firstCardCell = '';
    var lastRow = ws.rowCount || 0;
    for (var r = hdr.row + 1; r <= lastRow; r++) {
      var row = ws.getRow(r);
      var dateRaw = row.getCell(cols.date).value;
      var amount = cardNum(row.getCell(cols.amount).value);
      var merchant = cardText(row.getCell(cols.merchant).value).trim();
      var cancel = cardText(row.getCell(cols.cancel).value).trim().toUpperCase();
      var cardCell = cardText(row.getCell(cols.card).value).trim();
      if (cardCell && !firstCardCell) firstCardCell = cardCell;
      if (!cardCell && !dateRaw) { if (amount) skippedTotal++; continue; }   // 소계 줄
      if (!dateRaw && !amount) continue;
      if (cancel && cancel.charAt(0) === 'Y') { skippedCancel++; continue; }
      if (cancel.indexOf('취소') === 0) { skippedCancel++; continue; }
      var d = cardDate(dateRaw);
      if (!d) { if (amount) skippedTotal++; continue; }
      if (!amount) continue;
      txns.push({
        sheet: ws.name, row: r, date: d, amount: amount, merchant: merchant,
        qCell: cols.q, qText: cardText(row.getCell(cols.q).value).trim(),
        cancel: cancel, cardCell: cardCell
      });
    }
    card4 = card4Of(ws.name, firstCardCell);
    return { sheet: ws.name, card4: card4, txns: txns, skippedCancel: skippedCancel, skippedTotal: skippedTotal, headerRow: hdr.row, cols: cols, fallbackCols: fallback };
  }

  /* ------------------------------------------------------------- 전체 매칭 */
  /* ledgerRows: 장부 전체, txns: scanSheet 결과를 모은 것
     → txn 마다 {txn, idxs, q} 를 돌려준다(txn 은 그대로 참조) */
  function matchTxns(ledgerRows, txns) {
    var groups = buildLedgerGroups(ledgerRows);
    var byKey = {};
    txns.forEach(function (t) {
      var key = t.date + '|' + t.card4;
      (byKey[key] = byKey[key] || []).push(t);
    });
    var results = [];
    Object.keys(byKey).forEach(function (key) {
      var g = groups[key];
      var rows = g ? g.rows : [];
      var list = byKey[key];
      if (!rows.length) {
        list.forEach(function (t) { results.push({ txn: t, idxs: [], q: '', kind: 'none' }); });
        return;
      }
      assignGroup(rows, list).forEach(function (one) {
        results.push({ txn: one.txn, idxs: one.idxs, q: qTextFor(rows, one.idxs), kind: one.kind, ambiguous: !!one.ambiguous });
      });
    });
    return results;
  }

  /* ------------------------------------------- 엑셀 워크북에 채우기(exceljs) */
  /* opts: {overwrite:false} — 기본은 Q열이 비어 있는 줄만 채운다 */
  function fillWorkbook(wb, ledgerRows, opts) {
    opts = opts || {};
    var overwrite = !!opts.overwrite;
    var scanned = [], allTxns = [];
    wb.eachSheet(function (ws) {
      var s = scanSheet(ws);
      scanned.push(s);
      s.txns.forEach(function (t) { t.card4 = s.card4; allTxns.push(t); });
    });

    var results = matchTxns(ledgerRows, allTxns);
    var byTxn = {};
    results.forEach(function (r) { byTxn[r.txn.sheet + '#' + r.txn.row] = r; });

    var sheetStats = scanned.map(function (s) {
      return {
        sheet: s.sheet, card4: s.card4, total: s.txns.length,
        skippedCancel: s.skippedCancel, skippedTotal: s.skippedTotal,
        matched: 0, filled: 0, overwritten: 0, kept: 0, unmatched: 0, ambiguous: 0,
        fallbackCols: s.fallbackCols,
        samples: [], missed: [], doubts: []
      };
    });
    var statBy = {};
    sheetStats.forEach(function (st) { statBy[st.sheet] = st; });

    scanned.forEach(function (s) {
      var ws = wb.getWorksheet(s.sheet);
      var st = statBy[s.sheet];
      s.txns.forEach(function (t) {
        var r = byTxn[t.sheet + '#' + t.row];
        var q = (r && r.q) || '';
        if (!q) { st.unmatched++; if (st.missed.length < 12) st.missed.push({ date: t.date, amount: t.amount, merchant: t.merchant }); return; }
        st.matched++;
        if (t.qText) {
          if (!overwrite) { st.kept++; return; }
          st.overwritten++;
        } else {
          st.filled++;
        }
        if (r && r.ambiguous) {
          st.ambiguous++;
          if (st.doubts.length < 12) st.doubts.push({ date: t.date, amount: t.amount, merchant: t.merchant, q: q });
        }
        if (t.qCell) ws.getRow(t.row).getCell(t.qCell).value = q;
        if (st.samples.length < 8) st.samples.push({ date: t.date, amount: t.amount, merchant: t.merchant, q: q });
      });
    });

    var total = { total: 0, skippedCancel: 0, skippedTotal: 0, matched: 0, filled: 0, overwritten: 0, kept: 0, unmatched: 0, ambiguous: 0 };
    sheetStats.forEach(function (st) {
      ['total', 'skippedCancel', 'skippedTotal', 'matched', 'filled', 'overwritten', 'kept', 'unmatched', 'ambiguous'].forEach(function (k) {
        total[k] += st[k];
      });
    });
    var changed = total.filled + total.overwritten;
    return { sheets: sheetStats, total: total, changed: changed, txns: allTxns.length, results: results };
  }

  return {
    cardText: cardText,
    cardNum: cardNum,
    cardDate: cardDate,
    card4Of: card4Of,
    ledCard4: ledCard4,
    nameSim: nameSim,
    normName: normName,
    buildLedgerGroups: buildLedgerGroups,
    candList: candList,
    assignGroup: assignGroup,
    qTextFor: qTextFor,
    scanSheet: scanSheet,
    matchTxns: matchTxns,
    fillWorkbook: fillWorkbook
  };
});
