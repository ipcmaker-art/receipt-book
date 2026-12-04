/* 카드사용내역 Q열 채우기 — 경계 동작 시험 (합성 자료, 실제 장부 자료 없음)
   실행: node test/card/run_edge_test.js
   ① 소계 줄(A·D 비고 G만) 건너뜀 ② 취소여부 Y 건너뜀 ③ 기존 Q 보호/덮어쓰기
   ④ 시트 이름에 카드번호가 없을 때 A열(L074→0074) ⑤ 한 카드 건이 장부 여러 줄에 걸칠 때(부분합)
   ⑥ Q열 = '지점명(비고)' — 비고가 없으면 지점명만, 여러 비고는 중복 없이·최대 4개 뒤 '외 N'
   ⑦ 같은 날 같은 지점인데 비고 있는 줄과 빈 줄이 섞이면 빈 줄은 무시
   ⑧ 한 카드 건에 두 지점이 걸치면 두 지점을 모두 넣는다 — 상인점(형광등), 월배점(배관)
* v14(2026-12-04): Q열을 '지점명(비고)' 괄호 표기로, 여러 지점은 ', '로 잇는다.
* v12(2026-12-03): Q열에 명칭(item) 대신 비고(note)를 쓴다.
*/
const ExcelJS = require('../../exceljs.min.js');
const CardFill = require('../../card-fill-core.js');

let pass = 0, fail = 0;
function eq(label, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log((ok ? '  ✅ ' : '  ❌ ') + label + (ok ? '' : `\n     got=${JSON.stringify(got)}\n     want=${JSON.stringify(want)}`));
  ok ? pass++ : fail++;
}

/* 장부 — 2026-01-05 김해점 2512 (실제 장부와 같은 모양: 비고가 Q열에 들어간다) */
const ledger = [
  { date: '2026-01-05', branch: '김해점', store: '2512', item: '간식', spec: '', total: 18900, note: '간식' },
  { date: '2026-01-05', branch: '김해점', store: '2512', item: '수산후드배관', spec: '스파이럴(직관)', total: 159500, note: '수산후드배관' },
  { date: '2026-01-05', branch: '김해점', store: '2512', item: '', spec: '스파이럴(앨보)90', total: 106700, note: '' },
  { date: '2026-01-05', branch: '김해점', store: '2512', item: '', spec: '소켓', total: 12100, note: '' },
  { date: '2026-01-05', branch: '김해점', store: '2512', item: '', spec: '캡망', total: 9020, note: '' },
  { date: '2026-01-05', branch: '김해점', store: '2512', item: '', spec: '타포린', total: 57200, note: '' },
  { date: '2026-01-05', branch: '김해점', store: '2512', item: '', spec: '시로코팬(소형)', total: 196680, note: '' },
  { date: '2026-01-05', branch: '김해점', store: '2512', item: '', spec: 'U행가', total: 18865, note: 'U행가' },
  { date: '2026-01-05', branch: '김해점', store: '2512', item: '', spec: '써스밴드(H타입)', total: 6600, note: '써스밴드(H타입)' },
  { date: '2026-01-05', branch: '칠곡점', store: '2512-문수철물', item: '주차장철물', spec: '', total: 1000, note: '' },
  { date: '2026-01-05', branch: '사무실', store: '2462', item: '3019주유', spec: '', total: 60000, note: '3019유류대' },
  /* 한 카드 건이 두 지점에 걸치는 줄 — 60,000 + 40,000 = 100,000 */
  { date: '2026-01-05', branch: '상인점', store: '2512', item: '', spec: '형광등', total: 60000, note: '형광등' },
  { date: '2026-01-05', branch: '월배점', store: '2512', item: '', spec: '배관', total: 40000, note: '배관' },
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
  put(ws, 2, 'L512', '2026.01.05', 541200, '보온종합상사', 'N', null);      // 비어 있는 Q → 부분합, 비고 1개
  put(ws, 3, 'L512', '2026.01.05', 25465, '보온종합상사', 'N', null);       // 나머지 두 줄, 비고 2개
  put(ws, 4, 'L512', '2026.01.05', 18900, '(주) 장보고식자재마트 (월배점)', 'N', '김해점 간식'); // 기존 Q 유지
  put(ws, 5, 'L512', '2026.01.05', 1000, '문수철물', 'N', null);            // 단건, 비고 없음 → 지점명만
  put(ws, 6, 'L512', '2026.01.05', 100000, '철물도매', 'N', null);          // 두 지점에 걸친 한 건
  put(ws, 7, 'L512', '2026.01.05', 7777, '취소가맹점', 'Y', null);          // 취소 → 건너뜀
  const sub = ws.getRow(8); sub.getCell(7).value = 99999;                    // 소계 줄(A·D 없음)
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
  eq('541,200원 → 지점명(비고) — 비고 빈 줄은 무시', ws.getCell('Q2').value, '김해점(수산후드배관)');
  eq('25,465원 → 두 줄의 비고를 괄호 안에', ws.getCell('Q3').value, '김해점(U행가, 써스밴드(H타입))');
  eq('비고 없는 단건 → 지점명만(괄호 없음)', ws.getCell('Q5').value, '칠곡점');
  eq('한 건이 두 지점 → 두 지점 모두', ws.getCell('Q6').value, '상인점(형광등), 월배점(배관)');
  eq('기존 Q 유지', ws.getCell('Q4').value, '김해점 간식');
  eq('취소 줄(Q7) 건드리지 않음', ws.getCell('Q7').value, null);
  eq('소계 줄(Q8) 건드리지 않음', ws.getCell('Q8').value, null);
  eq('합계: 채움 4 · 기존유지 1 · 취소 1 · 소계 1', [res.total.filled, res.total.kept, res.total.skippedCancel, res.total.skippedTotal], [4, 1, 1, 1]);
  eq('카드번호 없는 시트는 A열에서(0074)', res.sheets[1].card4, '0074');
  eq('0074 시트는 장부에 0074 카드가 없어 미매칭', res.sheets[1].unmatched, 1);

  console.log('② 덮어쓰기 옵션:');
  wb = await build();
  res = CardFill.fillWorkbook(wb, ledger, { overwrite: true });
  eq('기존 Q도 바뀜(지점명(비고))', wb.getWorksheet('2512').getCell('Q4').value, '김해점(간식)');
  eq('덮어씀 1 · 기존유지 0', [res.total.overwritten, res.total.kept], [1, 0]);

  console.log('③ Q열 글자 규칙(qTextFor):');
  const qLedger = [
    { date: '2026-02-10', branch: '봉무점', store: '2512', item: '명칭A', total: 1000, note: '같은비고' },
    { date: '2026-02-10', branch: '봉무점', store: '2512', item: '명칭B', total: 2000, note: '같은비고' },
    { date: '2026-02-10', branch: '봉무점', store: '2512', item: '명칭C', total: 3000, note: '' },
    { date: '2026-02-10', branch: '봉무점', store: '2512', item: '명칭D', total: 4000, note: 'a' },
    { date: '2026-02-10', branch: '봉무점', store: '2512', item: '명칭E', total: 5000, note: 'b' },
    { date: '2026-02-10', branch: '봉무점', store: '2512', item: '명칭F', total: 6000, note: 'c' },
    { date: '2026-02-10', branch: '봉무점', store: '2512', item: '명칭G', total: 7000, note: 'd' },
    { date: '2026-02-10', branch: '봉무점', store: '2512', item: '명칭H', total: 8000, note: 'e' },
  ];
  eq('비고 2개가 같으면 한 번만', CardFill.qTextFor(qLedger, [0, 1]), '봉무점(같은비고)');
  eq('비고가 모두 비면 지점명만', CardFill.qTextFor(qLedger, [2]), '봉무점');
  eq('비고 있는 줄 + 빈 줄 섞이면 빈 줄 무시', CardFill.qTextFor(qLedger, [0, 2]), '봉무점(같은비고)');
  eq('비고가 5개를 넘으면 4개 + 외 N', CardFill.qTextFor(qLedger, [3, 4, 5, 6, 7]), '봉무점(a, b, c, d, 외 1)');
  eq('빈 묶음은 빈 글자', CardFill.qTextFor(qLedger, []), '');

  console.log('④ 장부 묶음이 비고를 보존(buildLedgerGroups):');
  const groups = CardFill.buildLedgerGroups([{ date: '2026-01-05', branch: '김해점', store: '2512-보온', item: '', total: 1000, note: ' 비고A ' }]);
  eq('note 그대로(앞뒤 공백 정리)', groups['2026-01-05|2512'].rows[0].note, '비고A');

  console.log('⑤ 한 카드 건 · 여러 지점(qTextFor):');
  const two = [
    { date: '2026-03-02', branch: '상인점', store: '2512', item: '', total: 60000, note: '형광등' },
    { date: '2026-03-02', branch: '월배점', store: '2512', item: '', total: 40000, note: '배관' },
  ];
  eq('두 지점 모두 — 각 지점 비고', CardFill.qTextFor(two, [0, 1]), '상인점(형광등), 월배점(배관)');
  eq('앞 지점 비고 없음 → 지점명만 + 뒤 지점 비고', CardFill.qTextFor([
    { branch: '상인점', note: '' }, { branch: '월배점', note: '배관' }
  ], [0, 1]), '상인점, 월배점(배관)');
  eq('같은 지점이 떨어져 있어도 한 번만', CardFill.qTextFor([
    { branch: '상인점', note: 'A' }, { branch: '월배점', note: 'B' }, { branch: '상인점', note: 'C' }
  ], [0, 1, 2]), '상인점(A, C), 월배점(B)');
  eq('지점이 비어 있으면 비고만', CardFill.qTextFor([{ branch: '  ', note: ' 비고 ' }], [0]), '비고');

  console.log(`\n결과: 통과 ${pass} · 실패 ${fail}`);
  process.exit(fail ? 1 : 0);
})();
