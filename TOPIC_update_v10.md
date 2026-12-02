# 영수증 장부 웹앱 — v10 (2026-12-02) 다중 기기 로그인(세션이 풀리던 문제)

## 지시 (핸드오프 `handoffs/🔐-다중-기기-로그인-풀림-수정`)

> "작업사진 웹앱과 영수증 장부에서 **로그인이 풀리는 문제를 근본적으로 해결**한다."
> · 같은 계정의 다중 기기 동시 로그인 허용 · 로그아웃은 그 토큰만
> · 화면의 임시 오류 방어(`sentToken`) 점검 · 실제 배포 주소에서 두 세션 동시 유지 검증

## 1. 서버(공용 NAS API) 수정 — `projects/nas-sql-server/server.py` 1.0.1

- `create_session()` 이 로그인마다 `DELETE FROM sessions WHERE app=? AND no=?` 로 **같은 계정의 옛 세션을 지우던 것**을 없앴다.
  이제 같은 계정으로 PC·폰·다른 브라우저에서 **동시에 로그인**해도 각 세션이 모두 유지된다.
- 계정당 최근 **20개**만 남기는 정리만 한다. 로그아웃(`/rb logout`)은 **그 토큰 한 건만** 지운다.
- **세션 만료 없음** — 기간·활동과 무관하게 유지, 서버 재기동에도 살아 있다.
- 전체 기록: `projects/nas-sql-server/SESSION-MULTI-DEVICE-2026-12-02.md`

## 2. 화면 수정 — `index.html`

`api()` 에 **부른 시점의 토큰(`sentToken`)** 검증을 넣었다.

```js
var sentToken = body.token || '';            // 부른 시점의 토큰
...
if (data && data.ok === false && data.code === 'auth'
    && action !== 'login' && action !== 'session' && action !== 'logout'
    && sentToken && sentToken === AUTH.token) {   // 지금 토큰과 같을 때만
  onSessionExpired(data.error);
}
```

- 로그아웃·재로그인 뒤 늦게 도착한 옛 응답이 **새 세션을 끊지 않는다**(작업사진 v60 과 같은 방식).
- 첫 화면 세션 확인(`init`)도 `initTok` 이 지금 토큰일 때만 결과를 반영한다.
- 통신 오류(`fetch` 실패·시간 초과)로는 세션을 건드리지 않는 동작은 그대로다.

## 3. 시험

- `test/run_session_guard_test.py` 새로 만듦 — `sentToken`·`initTok` 검사와 `<script>` 문법(quickjs) 통과.
- 서버 자체 시험(`nas-sql-server/tools/selftest.py`) 27항목 통과 — `/rb` 도 "다중 기기 두 토큰 동시 유지"·
  "한 기기 로그아웃해도 다른 기기 유지" 포함.

## 4. 배포·라이브 검증

- 커밋 **`d309ed1`** → `main` 푸시(Pages: main/루트), `?v=d309ed1` 에서 새 코드 확인.
- 라이브(`천재`/최고관리자): 화면 로그인(A) → 다른 기기 로그인(B, `/rb` 직접) → **B 로그인 뒤 A 화면 새로 고침해도 로그인 유지** →
  B 로그아웃해도 A 정상. 검증 세션은 모두 로그아웃해 정리, 장부 자료(3,064건)는 그대로.

## 5. 남은 것

- NAS 작업 스케줄러의 재기동용 1회 작업(`jbg_restart_once`)이 **비활성 상태로** 남아 있다(작업 삭제는 DSM 이 `연결 실패` 로 거부).
- 비밀번호를 바꿔도 다른 기기 세션은 살아 있다 — 필요하면 '비밀번호 변경 시 그 계정의 다른 세션 정리'를 넣을 수 있다.
