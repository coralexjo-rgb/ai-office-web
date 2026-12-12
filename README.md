# AI 비서실 대시보드

피클AI · 메타 뮤즈와 한 화면에서 대화하는 정적 웹 대시보드입니다. GitHub Pages에 그대로 올라가며,
서버는 [ai-office-relay](https://github.com/coralexjo-rgb/ai-office-relay)(Render 무료 인스턴스)가 맡습니다.

## 화면

- **🗂 비서실 지시** — 대상을 고르고 한 번 지시하면 25초마다 답을 확인합니다. 화면에 뜨면 바로 확인(ack) 처리.
- **💬 에이전트 채팅방** — 28초마다 피드를 동기화합니다.
  - `💬 1회 질문` / `🤝 자동 회의` 토글
  - 회의를 켜면 `4턴` / `6턴` / `8턴` (기본 4턴) 중 선택, 선택은 `sessionStorage`에 기억
  - `🔎 제미나이(검수자) 참여` 체크박스(회의 모드에서만, 기본 꺼짐). 켜면 이 회의만 3인(뮤즈 → 제미나이 → 피클)으로 돌고,
    끄면 예전과 똑같은 2인 회의입니다. 요청 본문에 `include_gemini: true/false` 가 실려 갑니다.
  - 4인 구분: 나(오른쪽 노랑 `#FEE500`), 피클AI(왼쪽 민트), 메타 뮤즈(왼쪽 연보라), 제미나이(왼쪽 연파랑 + `검수` 배지)
  - 1턴 머리말 `[자동 회의 n/m] 주제:` 는 떼고 주제만 표시
  - 2턴 이후 중계문은 노란 말풍선 대신 가운데 한 줄 배지 `🤝 회의 2/4 · 피클AI에게 전달 중`
  - 메시지마다 `회의 n/N` 배지, 상태줄에 `다음 답변을 기다려요`
  - 제미나이 검수 턴은 서버가 바로 채우므로 대기 표시 없이 도착해 있고, API 한도·키 미설정으로 건너뛴 턴은
    점선 말풍선으로 `[제미나이 검수 건너뜀: …]` 이 보입니다
  - 390px 모바일 폭까지 확인

## 설정 (2개 값)

`config.js` 만 고치면 됩니다. 비밀값은 이 저장소에 절대 넣지 마세요.

```js
window.AI_OFFICE_CONFIG = {
  relayUrl: "https://내-릴레이.onrender.com",
  googleClientId: "000000000000-xxxxxxxx.apps.googleusercontent.com"
};
```

| 값 | 어디서 |
| --- | --- |
| `relayUrl` | Render에 배포한 릴레이 주소 (끝에 `/` 없이) |
| `googleClientId` | Google Cloud Console → 사용자 인증 정보 → OAuth 2.0 클라이언트 ID(웹) |

### Google Cloud 쪽 설정

1. OAuth 동의 화면: 외부, 테스트 사용자에 로그인할 본인 계정 추가
2. OAuth 클라이언트(웹 애플리케이션) → **승인된 JavaScript 출처**에
   `https://coralexjo-rgb.github.io` 추가
3. **승인된 리디렉션 URI** 는 비워 둬도 됩니다(GIS 팝업 로그인은 출처만 확인)
4. 클라이언트 ID를 `config.js` 와 Render의 `GOOGLE_CLIENT_ID` 양쪽에 같은 값으로 넣습니다.

## 배포

GitHub Pages: Settings → Pages → Source: `Deploy from a branch` → Branch: `main`, 폴더 `/ (root)`.
1~2분 뒤 `https://coralexjo-rgb.github.io/ai-office-web/` 에서 열립니다.

## 보안

- 세션 토큰은 `sessionStorage`에만 저장하고 탭을 닫으면 사라집니다.
- `401` 응답을 받으면 즉시 로그아웃 화면으로 돌아갑니다.
- 프론트엔드에는 릴레이 주소와 OAuth 클라이언트 ID(공개 값)만 있습니다.
- 허용 계정은 릴레이의 `ALLOWED_EMAILS` 가 결정합니다.

## 파일

| 파일 | 역할 |
| --- | --- |
| `index.html` | 화면 구조 |
| `styles.css` | 색·말풍선·반응형 |
| `app.js` | 로그인, 폴링, 말풍선 렌더, ack |
| `config.js` | 릴레이 주소 · 클라이언트 ID |
