/* 카드사용내역 Q열 채우기 — 경계 동작 시험 (합성 자료, 실제 장부 자료 없음)
   실행: node test/card/run_edge_test.js
   ① 소계 줄(A·D 비고 G만) 건너뜀 ② 취소여부 Y 건너뜀 ③ 기존 Q 보호/덮어쓰기
   ④ 시트 이름에 카드번호가 없을 때 A열(L074→0074) ⑤ 한 카드 건이 장부 여러 줄에 걸칠 때(부분합)
*/
const ExcelJS = require('../../exceljs.min.js');
const CardFill = require('../../card-fill-core.js');

let pass = 0, fail = 0;
function eq(label, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log((ok ? '  ✅ ' : '  ❌ ') + label + (ok ? '' : `\n     got=${JSON.stringify(got)}\n     want=${JSON.stringify(want)}`));
  ok ? pass++ : fail++;
}

/* 장부 — 2026-01-05 김해점 2512 (실제 장부와 같은 모양: 첫 줄만 명칭, 아래 줄은 규격만) */
const ledger = [
  { date: '2026-01-05', branch: '김해점', store: '2512', item: '간식', spec: '', total: 18900 },
  { date: '2026-01-05', branch: '김해점', store: '2512', item: '수산후드배관', spec: '스파이럴(직관)', total: 159500 },
  { date: '2026-01-05', branch: '김해점', store: '2512', item: '', spec: '스파이럴(앨보)90', total: 106700 },
  { date: '2026-01-05', branch: '김해점', store: '2512', item: '', spec: '소켓', total: 12100 },
  { date: '2026-01-05', branch: '김해점', store: '2512', item: '', spec: '캡망', total: 9020 },
  { date: '2026-01-05', branch: '김해점', store: '2512', item: '', spec: '타포린', total: 57200 },
  { date: '2026-01-05', branch: '김해점', store: '2512', item: '', spec: '시로코팬(소형)', total: 196680 },
  { date: '2026-01-05', branch: '김해점', store: '2512', item: '', spec: 'U행가', total: 18865 },
  { date: '2026-01-05', branch: '김해점', store: '2512', item: '', spec: '써스밴드(H타입)', total: 6600 },
  { date: '2026-01-05', branch: '칠곡점', store: '2512-문수철물', item: '주차장철물', spec: '', total: 1000 },
  { date: '2026-01-05', branch: '사무실', store: '2462', item: '3019주유', spec: '', total: 60000 },
];

function header(ws) {
  ws.getRow(1).values = ['이용\n카드', '', '', '이용일시', '', '승인번호', '이용금액', '가맹점명', '', '', '', '매출종류', '', '할부기간', '', '취소여부', ' 사용내역', 'R'];
}
function put(ws, r, card, date, amount, merchant, cancel, q) {
  const row = ws.getRow(r);
  row.getCell(1).value = card;
  row.getCell(4).value = date;
  row.getCell(7).value = amount;
  row.getCell(8).value = merchant;
  row.getCell(16).value = cancel;
  if (q != null) row.getCell(17).value = q;
}

async function build() {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('2512');
  header(ws);
  put(ws, 2, 'L512', '2026.01.05', 541200, '보온종합상사', 'N', null);      // 비어 있는 Q → 부분합으로 채움
  put(ws, 3, 'L512', '2026.01.05', 25465, '보온종합상사', 'N', null);       // 나머지 두 줄
  put(ws, 4, 'L512', '2026.01.05', 18900, '(주) 장보고식자재마트 (월배점)', 'N', '김해점 간식'); // 기존 Q 유지
  put(ws, 5, 'L512', '2026.01.05', 1000, '문수철물', 'N', null);            // 단건
  put(ws, 6, 'L512', '2026.01.05', 7777, '취소가맹점', 'Y', null);          // 취소 → 건너뜀
  const sub = ws.getRow(7); sub.getCell(7).value = 99999;                    // 소계 줄(A·D 없음)
  const ws2 = wb.addWorksheet('카드내역');                                   // 이름에 번호 없음 → A열 L074
  header(ws2);
  put(ws2, 2, 'L074', '2026.01.05', 60000, '대천주유소', 'N', null);         // 장부 2462 라 카드가 달라 매칭 안 됨
  return wb;
}

(async () => {
  console.log('① 기본(비어 있는 Q만):');
  let wb = await build();
  let res = CardFill.fillWorkbook(wb, ledger, {});
  const ws = wb.getWorksheet('2512');
  eq('541,200원 → 김해점, 수산후드배관', ws.getCell('Q2').value, '김해점, 수산후드배관');
  eq('25,465원 → 남은 두 줄(명칭 없어 규격 사용)', ws.getCell('Q3').value, '김해점, U행가, 써스밴드(H타입)');
  eq('기존 Q 유지', ws.getCell('Q4').value, '김해점 간식');
  eq('취소 줄(Q6) 건드리지 않음', ws.getCell('Q6').value, null);
  eq('소계 줄(Q7) 건드리지 않음', ws.getCell('Q7').value, null);
  eq('합계: 채움 3 · 기존유지 1 · 취소 1 · 소계 1', [res.total.filled, res.total.kept, res.total.skippedCancel, res.total.skippedTotal], [3, 1, 1, 1]);
  eq('카드번호 없는 시트는 A열에서(0074)', res.sheets[1].card4, '0074');
  eq('0074 시트는 장부에 0074 카드가 없어 미매칭', res.sheets[1].unmatched, 1);

  console.log('② 덮어쓰기 옵션:');
  wb = await build();
  res = CardFill.fillWorkbook(wb, ledger, { overwrite: true });
  eq('기존 Q도 바뀜', wb.getWorksheet('2512').getCell('Q4').value, '김해점, 간식');
  eq('덮어씀 1 · 기존유지 0', [res.total.overwritten, res.total.kept], [1, 0]);

  console.log(`\n결과: 통과 ${pass} · 실패 ${fail}`);
  process.exit(fail ? 1 : 0);
})();
