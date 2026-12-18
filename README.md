# 갈피 (Galpi)

논문 PDF를 그대로 펴 놓고 읽는 Windows 데스크톱 앱이에요. 중요한 문장은 결과, 방법, 새로운 점, 한계별로 색이 칠해지고, 읽다가 막히는 문장이나 그림, 표, 식은 바로 Claude에게 물어볼 수 있어요. 매일 새 논문을 골라 주는 피드, 읽기 습관 기록, 안드로이드 폰 앱도 함께 있어요.

## 설치

1. [Releases](https://github.com/gyuch-an02/galpi/releases/latest)에서 `Galpi_…_x64-setup.exe`를 받아 설치해요. 새 버전이 나오면 갈피가 스스로 업데이트해요.
2. 갈피는 이 PC에 설치된 [Claude Code](https://docs.claude.com/en/docs/claude-code/overview)의 로그인으로 내 Claude 구독을 써요. 처음 켜면 설치와 로그인을 안내해요. 로그인은 Anthropic의 로그인 페이지에서 하고, 갈피는 비밀번호나 토큰을 받지도 저장하지도 않아요.
3. 폰에서도 읽으려면 같은 Releases의 `Galpi.apk`를 안드로이드 폰에 설치해요. 폰은 [Tailscale](https://tailscale.com)로 집 PC의 갈피에 연결해서 라이브러리와 Claude를 써요. 연결 방법은 PC 갈피의 설정에서 "폰 연결하기"를 누르면 나와요.

## 논문 정보 출처

- 참고문헌 조회, 관련 논문, 피드 추천, 인용 수와 한 줄 요약은 [Semantic Scholar](https://www.semanticscholar.org)의 Academic Graph API와 Recommendations API에서 가져와요. 요청은 1초에 한 번을 넘지 않게 보내고, 받은 결과는 PC에 저장해 같은 논문을 다시 묻지 않아요. Semantic Scholar API 키는 설정에서 각자 자기 키를 넣을 수 있고, 키 없이도 동작해요.
- 공개된 PDF는 arXiv, Europe PMC와 Semantic Scholar가 알려 주는 오픈 액세스 주소에서 받아요. 피드의 그림은 arXiv 논문의 HTML 판에서 가져와요.

## 구조

- `app/`: 화면 (React, Tauri 2). PC 앱과 폰 앱이 같은 화면을 써요.
- `engine/`: PDF 분석, Claude 호출, 라이브러리, 피드를 맡는 Python 엔진. PC 앱 안에서 함께 실행돼요.
- `mobile/`: 안드로이드 앱 껍데기 (Tauri 2).

### 개발

```sh
# 엔진 (Claude 없이 예시 답으로 동작)
cd engine && python -m galpi_engine --fake --data /tmp/galpi-dev --port 47813 --token devtoken
# 화면
cd app && npm install && npx vite --port 1420
# 브라우저에서 http://127.0.0.1:1420/?engine=47813&token=devtoken
# 엔진 테스트
cd engine && python -m pytest -q tests
```

릴리스는 GitHub Actions의 Release 워크플로가 Windows 설치 파일과 서명된 `Galpi.apk`를 함께 만들어 올려요.
