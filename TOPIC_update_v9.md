# 영수증 장부 웹앱 — v9 (2026-12-02) NAS 서버 전환

## 지시

> "작업사진이랑 영수증 웹앱 둘 다 나스 서버로 바로 연결할게요" → "좋아"

## 바뀐 것

- `index.html` 의 `var API = 'https://script.google.com/macros/s/AKfycbx…/exec'` →
  **`var API = 'https://dsnine.i234.me:5001/rb'`** (옛 주소는 바로 위 주석에 남겨 두었다).
- 화면·`Code.gs` 는 그대로다. 서버 `server.py` 의 `/rb` 가 v8 규격(`login`·`session`·`list`·`save`·`update`·
  `delete`·`branches`·`branchcounts`·`addbranch`·`renamebranch`·`deletebranch`·`readreceipt`·`stafflist`…)을
  같은 모양으로 돌려주도록 이미 맞춰져 있어 주소만 바꾸면 된다.
- 배포: 커밋 `dad4bf5` (`main`, GitHub Pages). 미리보기 폴더 `nas-preview/` 로 먼저 검증한 뒤 루트로 옮기고 폴더 삭제.

## 라이브 검증 (`천재`/최고관리자, 2026-12-02 11:5x)

| 동작 | 결과 |
|---|---|
| 로그인 | 200 · `천재` 최고관리자 · 지점 45곳 |
| 이번 달 조회 | 282ms · 3건 · 84,000원 |
| 전체 기간 조회 | 496ms · **3,064건 · 769,636,055원** · 200건 표시 후 [▼ 더 보기 2,864건] |
| 저장 | 31ms → 3,065건(+1,000원) 확인 |
| 삭제 | 24ms → 3,064건 복귀(원상) |
| 지점별 건수 | 56ms |
| 제미나이 영수증 인식 | **정상** — 합성 영수증 1장 → 3품목(74,500원)이 지출내역서 표에 채워짐(저장 안 함) |

## 제미나이(영수증 인식) 서버 쪽 수정 — NAS `server.py`

- 키: Apps Script 스크립트 속성 `GEMINI_API_KEY`(53자, `AQ.…`) → `/volume1/jbg_apps/data/gemini_key.txt`.
- 모델: `gemini-2.5-flash` 는 신규 사용자에게 404 → 목록에서 뺐다. 지금은 **`gemini-3.5-flash-lite` → `gemini-flash-latest`** 순.
- `generationConfig.thinkingConfig = {thinkingBudget: 0}` 를 주면 `gemini-3.5-flash-lite` 가 **400(INVALID_ARGUMENT)** — 빼고 부른다.
- 서버 재기동으로 반영(작업 스케줄러 임시 작업 `jbg_restart_server` 사용, **그 작업이 NAS 에 남아 있어 삭제 필요** — DSM `연결 실패` 로 두 번 실패).

## 알아둘 것

- 이제 장부의 원본은 NAS SQLite(`/volume1/jbg_apps/data/jbg_apps.db`)이고 **구글 시트는 옛 저장소**다(더 쌓이지 않음).
- 작업사진 앱의 지출 표시는 같은 NAS 의 `receipts` 를 읽는다(같은 서버 DB).
- 화면은 그대로 두었으므로 새 버전 번호는 앱 안에 없다(v9 는 이 문서의 표기).
