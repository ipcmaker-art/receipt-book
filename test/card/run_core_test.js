/* 카드사용내역 Q열 채우기 — 실제 자료 시험 (node)
   실행:  node test/card/run_core_test.js [--overwrite]
   대상:  attachments/2026-12-02/2026년 카드내역(10월)-*.xlsx + test/card/ledger.json(장부 전체)
   v12(2026-12-03): Q열 = '지점명, 비고' (비고가 비면 지점명만) — 명칭은 쓰지 않는다.
* v12: Q열이 '지점명 + 비고' 규칙을 지켰는지 결과 전체를 되짚어 검사한다.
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

  /* Q열 검사 — 채운 글자는 반드시 '지점명' 또는 '지점명, 비고…' 이어야 한다(명칭이 섞이면 실패) */
  const groups = CardFill.buildLedgerGroups(ledger);
  const bad = [];
  let withNote = 0, branchOnly = 0;
  res.results.forEach(r => {
    if (!r.q || !r.idxs || !r.idxs.length) return;
    const g = groups[r.txn.date + '|' + r.txn.card4];
    if (!g) { bad.push({ q: r.q, why: '장부 묶음 없음' }); return; }
    const rows = r.idxs.map(i => g.rows[i]);
    const branch = rows[0].branch;
    const notes = rows.map(x => x.note).filter(Boolean);
    let parts = r.q.split(', ');
    let rest = parts.slice(1);
    if (rest.length && /^외 \d+$/.test(rest[rest.length - 1])) rest = rest.slice(0, -1);
    const okBranch = parts[0] === branch;
    const okNotes = rest.every(p => notes.indexOf(p) >= 0);
    if (okBranch && okNotes) { rest.length ? withNote++ : branchOnly++; }
    else bad.push({ q: r.q, branch, notes, why: '지점/비고 불일치' });
  });
  console.log('\n== Q열 규칙 검사 ==');
  console.log(`매칭된 Q열 ${withNote + branchOnly + bad.length} · 비고 포함 ${withNote} · 지점명만 ${branchOnly} · 규칙 위반 ${bad.length}`);
  const withNoteEx = res.results.filter(r => r.q && r.q.indexOf(', ') >= 0).slice(0, 5);
  withNoteEx.forEach(r => console.log(`  예) ${r.txn.date} ${r.txn.amount} → ${r.q}`));
  if (bad.length) {
    bad.slice(0, 10).forEach(x => console.log('  ❌', JSON.stringify(x, null, 0)));
    process.exitCode = 1;
  } else {
    console.log('  ✅ 모든 Q열이 지점명 + 그 줄들의 비고로만 이루어졌습니다(명칭 사용 0).');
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
