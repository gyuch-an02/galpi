# 갈피 (Galpi)

**논문에 파묻히지 말고, 갈피를 잡으세요.**

갈피는 논문 PDF를 그대로 펴 놓고 Claude와 함께 읽는 Windows 데스크톱 앱입니다.

- 중요한 문장에 결과, 방법, 새로운 점, 한계별로 색이 칠해져서 어디부터 읽을지 바로 보입니다.
- Claude가 논문을 먼저 읽고, 읽는 곳마다 안내 카드로 무엇이 중요한지 말해 줍니다. 결과를 보기 전에 먼저 예상해 보고, 며칠 만에 다시 열면 지난 이야기를 들을 수 있습니다. 모두 설정에서 끌 수 있습니다.
- 막히는 문장을 누르면 그 자리에서 설명과 번역이 뜨고, 이어서 물어볼 수 있습니다. 물은 내용은 접어 두었다가 언제든 다시 펼쳐 볼 수 있습니다.
- 그림, 표, 식 옆의 G를 누르면 그것이 무엇을 보여 주는지 설명해 주고, 그것에 대해서도 더 물어볼 수 있습니다.
- 본문의 인용 번호를 누르면 어떤 논문인지 보여 주고, 라이브러리에 바로 넣을 수 있습니다.
- 읽은 논문을 바탕으로 매일 새 논문을 골라 주는 피드와, 비슷한 논문·바탕이 된 논문·후속 논문을 이어 주는 관련 논문 목록이 있습니다. 폰에서는 피드를 카드뉴스처럼 넘겨 봅니다.
- 다 읽은 논문은 마무리 문제 다섯 개를 모두 맞히면 내 메모가 적힌 책갈피로 남습니다. 오래 읽고 많이 물어본 논문일수록 종이, 리본, 가죽, 금박 순으로 좋은 책갈피가 되고, 받은 책갈피는 책갈피함에 모입니다.
- 하루 한 절씩 읽는 습관을 연속 기록으로 챙겨 주고, 안드로이드 폰에서도 이어 읽을 수 있습니다. 폰에서는 논문을 확대하지 않고 큰 글자 한 단으로 읽을 수 있고, 문단 바로 아래에 번역을 펼쳐 볼 수도 있습니다.

## 필요한 것

- Windows 10 또는 11 (64비트) PC
- Claude Code를 쓸 수 있는 Claude 계정: Pro, Max, Ultra 요금제나 Team, Enterprise 좌석, 또는 Claude Console 계정입니다. Claude 무료 요금제에는 Claude Code가 없어서 갈피를 쓸 수 없습니다.
- 폰에서도 읽으려면 안드로이드 폰과 [Tailscale](https://tailscale.com) (무료)

## 설치

1. [Releases](https://github.com/gyuch-an02/galpi/releases/latest)에서 `Galpi_…_x64-setup.exe`를 받아 실행합니다. 갈피 설치 파일에는 코드 서명 인증서가 없어서 "Windows의 PC 보호" 창이 뜰 수 있습니다. 이 저장소의 Releases에서 받은 파일이 맞다면 "추가 정보"를 누른 뒤 "실행"을 누르면 설치됩니다. 설치한 뒤에는 새 버전이 나올 때마다 갈피가 스스로 업데이트합니다.
2. 갈피는 이 PC에 설치된 [Claude Code](https://code.claude.com/docs/en/setup)를 통해 Claude를 사용합니다. Claude Code가 없으면 갈피 첫 화면에 설치 명령이 나옵니다. Windows PowerShell을 열고 아래 명령을 붙여 넣어 실행하면 됩니다.

   ```powershell
   irm https://claude.ai/install.ps1 | iex
   ```

3. 갈피 첫 화면에서 "Claude로 로그인"을 누르면 브라우저에 Anthropic의 로그인 페이지가 열립니다. 로그인하고 승인(Authorize)까지 누르면 갈피 화면이 저절로 바뀝니다. 갈피는 비밀번호나 토큰을 받지도, 저장하지도 않습니다.

   브라우저에 코드가 나오거나 로그인을 마쳤는데도 갈피가 그대로라면, 갈피의 "Claude Code 창에서 로그인하기"를 누릅니다. 새로 열린 창의 안내를 따라 로그인하고, 코드가 나오면 그 창에 붙여 넣은 뒤 Enter를 누르면 됩니다. PowerShell에서 `claude auth login`을 실행해 로그인한 뒤 갈피 창으로 돌아와도 됩니다.
4. PDF 파일이나 폴더를 갈피 창에 끌어 놓으면 라이브러리에 들어갑니다. 처음 켤 때 나오는 안내를 따라가면 주요 기능을 한 번씩 써 볼 수 있고, 나중에는 <kbd>F1</kbd>로 도움말을 열 수 있습니다.

### 폰에서 읽기

같은 Releases의 `Galpi.apk`를 안드로이드 폰에 설치합니다. 폰은 [Tailscale](https://tailscale.com)로 집 PC의 갈피에 연결해서 라이브러리와 Claude를 사용합니다. PC와 폰에 Tailscale을 설치하고 같은 계정으로 로그인한 뒤, PC 갈피의 설정에서 "폰 연결하기"를 누르고 폰 갈피로 QR 코드를 찍으면 연결됩니다.

## 알아 둘 점

- 질문, 설명, 요약, 하이라이트는 각자 로그인한 Claude 계정의 사용량으로 처리됩니다. 논문을 처음 열 때 하이라이트와 요약을 자동으로 만들기 때문에 그때도 사용량이 쓰입니다.
- 라이브러리, 메모, 읽은 기록은 내 PC와, 연결했다면 내 폰에만 저장됩니다. 논문 내용은 질문과 요약을 위해 Claude로 보내고, 논문 제목과 식별자는 아래의 논문 정보를 찾기 위해 Semantic Scholar로 보냅니다.
- 갈피는 개인이 만든 비공식 앱입니다. Anthropic이나 Semantic Scholar가 만들거나 보증하는 앱이 아닙니다.
- 문제가 생기면 [Issues](https://github.com/gyuch-an02/galpi/issues)에 남겨 주세요.

## 논문 정보 출처

- 참고문헌 조회, 관련 논문, 피드 추천, 인용 수와 한 줄 요약은 [Semantic Scholar](https://www.semanticscholar.org)의 Academic Graph API와 Recommendations API에서 가져옵니다. 요청은 1초에 한 번을 넘지 않게 보내고, 받은 결과는 PC에 저장해 같은 논문을 다시 묻지 않습니다. Semantic Scholar API 키는 설정에서 각자 자기 키를 넣을 수 있고, 키가 없어도 동작합니다.
- 공개된 PDF는 arXiv, Europe PMC와 Semantic Scholar가 알려 주는 오픈 액세스 주소에서 받습니다. 피드의 그림은 arXiv 논문의 HTML 판에서 가져옵니다.

## 구조

- `app/`: 화면 (React, Tauri 2). PC 앱과 폰 앱이 같은 화면을 사용합니다.
- `engine/`: PDF 분석, Claude 호출, 라이브러리, 피드를 맡는 Python 엔진. PC 앱 안에서 함께 실행됩니다.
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

릴리스는 GitHub Actions의 Release 워크플로가 Windows 설치 파일과 서명된 `Galpi.apk`를 함께 만들어 올립니다.
