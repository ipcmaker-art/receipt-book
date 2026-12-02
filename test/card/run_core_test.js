/* 카드사용내역 Q열 채우기 — 실제 자료 시험 (node)
   실행:  node test/card/run_core_test.js [--overwrite]
   대상:  attachments/2026-12-02/2026년 카드내역(10월)-*.xlsx + test/card/ledger.json(장부 전체)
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

  console.log('\n== 채움 예 (시트별 4건) ==');
  res.sheets.forEach(s => s.samples.slice(0, 4).forEach(x => console.log(`${s.sheet} ${x.date} ${x.amount} ${x.merchant.slice(0, 22)} → ${x.q}`)));

  console.log('\n== 미매칭 예 (시트별 6건) ==');
  res.sheets.forEach(s => s.missed.slice(0, 6).forEach(x => console.log(`${s.sheet} ${x.date} ${x.amount} ${x.merchant.slice(0, 30)}`)));

  const buf = await wb.xlsx.writeBuffer();
  fs.writeFileSync(OUT, Buffer.from(buf));
  fs.writeFileSync(path.join(__dirname, 'summary.json'), JSON.stringify(res, null, 1));
  console.log('\n저장 완료', OUT, Buffer.from(buf).length, 'bytes');
})();
