/* 카드사용내역 Q열 채우기 — 실제 자료 시험 (node)
   실행:  node test/card/run_core_test.js [--overwrite]
   대상:  attachments/2026-12-02/2026년 카드내역(10월)-*.xlsx + test/card/ledger.json(장부 전체)
   v14(2026-12-04): Q열 = '지점명(비고)' (비고가 비면 지점명만), 한 카드 건이 두 지점에 걸치면
                    '상인점(형광등), 월배점(배관)' 처럼 지점을 모두 넣는다 — 명칭은 쓰지 않는다.
* Q열이 위 규칙을 지켰는지 결과 전체를 되짚어 검사한다(괄호 안 비고·지점 순서·빈 줄 무시).
*/
const ExcelJS = require('../../exceljs.min.js');
const CardFill = require('../../card-fill-core.js');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '../../..');
const SRC = path.join(ROOT, '../attachments/2026-12-02/2026년 카드내역(10월)-d26d12040c1b43fcad57604f6a58af5c.xlsx');
const OUT = path.join(__dirname, '카드내역_채움_결과.xlsx');
const overwrite = process.argv.indexOf('--overwrite') >= 0;

(async () => {
  const ledger = JSON.parse(fs.readFileSync(path.join(__dirname, 'ledger.json'), 'utf8'));
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(fs.readFileSync(SRC));
  const t0 = Date.now();
  const res = CardFill.fillWorkbook(wb, ledger, { overwrite: overwrite });
  const ms = Date.now() - t0;

  const pad = (s, n) => String(s).padEnd(n, ' ');
  console.log('== 시트별 ==');
  console.log(pad('시트', 8), pad('카드건', 7), pad('매칭', 6), pad('채움', 6), pad('덮어씀', 7), pad('기존유지', 8), pad('미매칭', 7), ' 취소/소계');
  res.sheets.forEach(s => {
    console.log(pad(s.sheet, 8), pad(s.total, 7), pad(s.matched, 6), pad(s.filled, 6), pad(s.overwritten, 7), pad(s.kept, 8), pad(s.unmatched, 7), ` ${s.skippedCancel}/${s.skippedTotal}`);
  });
  const t = res.total;
  console.log('== 전체 ==');
  console.log(`카드건 ${t.total} · 매칭 ${t.matched}(${(t.matched / Math.max(1, t.total) * 100).toFixed(1)}%) · 채움 ${t.filled} · 덮어씀 ${t.overwritten} · 기존유지 ${t.kept} · 미매칭 ${t.unmatched} · 취소 ${t.skippedCancel} · 소계 ${t.skippedTotal}`);
  console.log(`소요 ${ms}ms · 결과 ${OUT}`);

  /* Q열 검사 — '지점명(비고…)' 또는 '지점명'. 여러 지점이면 ', '로 잇는다(명칭이 섞이면 실패). */
  /* 괄호 깊이를 지키며 ', '로 나눈다 — 비고 안에 괄호가 있어도(예: 써스밴드(H타입)) 한 덩어리 */
  const splitTop = (s) => {
    const out = []; let depth = 0, cur = '';
    for (const ch of s) {
      if (ch === '(') depth++;
      else if (ch === ')') depth = Math.max(0, depth - 1);
      if (ch === ',' && depth === 0) { out.push(cur); cur = ''; continue; }
      cur += ch;
    }
    out.push(cur);
    return out.map(x => x.trim()).filter(Boolean);
  };
  const parseQ = (q) => splitTop(q).map(part => {
    const k = part.match(/^([^(]*)\((.*)\)$/s);
    if (!k) return { branch: part.trim(), notes: [] };
    return { branch: k[1].trim(), notes: splitTop(k[2]) };
  });
  /* '하누뜰(황금점)' 처럼 지점 이름 자체에 괄호가 있는 곳이 있다 — 그 줄들의 지점 이름으로 되짚는다 */
  const parseQWith = (q, branchNames) => splitTop(q).map(part => {
    const names = branchNames.slice().sort((a, b) => b.length - a.length);
    for (const b of names) {
      if (part === b) return { branch: b, notes: [] };
      if (part.indexOf(b + '(') === 0 && part.endsWith(')')) {
        return { branch: b, notes: splitTop(part.slice(b.length + 1, -1)) };
      }
    }
    return parseQ(part)[0];
  });

  const groups = CardFill.buildLedgerGroups(ledger);
  const bad = [];
  let withNote = 0, branchOnly = 0, multi = 0;
  res.results.forEach(r => {
    if (!r.q || !r.idxs || !r.idxs.length) return;
    const g = groups[r.txn.date + '|' + r.txn.card4];
    if (!g) { bad.push({ q: r.q, why: '장부 묶음 없음' }); return; }
    const rows = r.idxs.map(i => g.rows[i]);
    /* 그 줄들이 실제로 가진 지점 순서와 비고(빈 줄 무시·중복 없이) */
    const order = [], notesBy = new Map();
    rows.forEach(x => {
      if (!notesBy.has(x.branch)) { notesBy.set(x.branch, []); order.push(x.branch); }
      const arr = notesBy.get(x.branch);
      if (x.note && arr.indexOf(x.note) < 0) arr.push(x.note);
    });
    const got = parseQWith(r.q, order);
    const why = [];
    if (got.map(p => p.branch).join('|') !== order.join('|')) why.push('지점 순서·개수 불일치');
    got.forEach(p => {
      const want = (notesBy.get(p.branch) || []).slice();
      let gotNotes = p.notes.slice();
      if (gotNotes.length && /^외 \d+$/.test(gotNotes[gotNotes.length - 1])) gotNotes = gotNotes.slice(0, -1);
      const wantCapped = want.length > 4 ? want.slice(0, 4) : want;
      if (JSON.stringify(gotNotes) !== JSON.stringify(wantCapped)) why.push(`${p.branch} 비고 불일치`);
    });
    const capHit = [...notesBy.values()].some(a => a.length > 4);
    if (capHit && !/외 \d+\)$/.test(r.q)) why.push('외 N 표기 빠짐');
    if (why.length) { bad.push({ q: r.q, rows: rows.map(x => x.branch + '/' + x.note), why: why.join(', ') }); return; }
    if (order.length > 1) multi++;
    if (got.some(p => p.notes.length)) withNote++; else branchOnly++;
  });
  console.log('\n== Q열 규칙 검사 ==');
  console.log(`매칭된 Q열 ${withNote + branchOnly + bad.length} · 비고 포함 ${withNote} · 지점명만 ${branchOnly} · 지점 둘 이상 ${multi} · 규칙 위반 ${bad.length}`);
  const withNoteEx = res.results.filter(r => r.q && r.q.indexOf('(') >= 0).slice(0, 5);
  withNoteEx.forEach(r => console.log(`  예) ${r.txn.date} ${r.txn.amount} → ${r.q}`));
  const multiEx = res.results.filter(r => r.q && splitTop(r.q).length > 1).slice(0, 5);
  multiEx.forEach(r => console.log(`  예(여러 지점) ${r.txn.date} ${r.txn.amount} → ${r.q}`));
  if (bad.length) {
    bad.slice(0, 10).forEach(x => console.log('  ❌', JSON.stringify(x, null, 0)));
    process.exitCode = 1;
  } else {
    console.log('  ✅ 모든 Q열이 지점별 지점명(비고)로만 이루어졌습니다(명칭 사용 0, 빈 비고 줄 무시).');
  }

  console.log('\n== 채움 예 (시트별 4건) ==');
  res.sheets.forEach(s => s.samples.slice(0, 4).forEach(x => console.log(`${s.sheet} ${x.date} ${x.amount} ${x.merchant.slice(0, 22)} → ${x.q}`)));

  console.log('\n== 미매칭 예 (시트별 6건) ==');
  res.sheets.forEach(s => s.missed.slice(0, 6).forEach(x => console.log(`${s.sheet} ${x.date} ${x.amount} ${x.merchant.slice(0, 30)}`)));

  const buf = await wb.xlsx.writeBuffer();
  fs.writeFileSync(OUT, Buffer.from(buf));
  fs.writeFileSync(path.join(__dirname, 'summary.json'), JSON.stringify(res, null, 1));
  console.log('\n저장 완료', OUT, Buffer.from(buf).length, 'bytes');
})();
