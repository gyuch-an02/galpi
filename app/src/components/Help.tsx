// Help: how each part of Galpi works, every shortcut, and the tours to replay.
import { Combo, Icon, IconButton, useDismiss, useFocusTrap } from "../ui";
import type { TourName } from "./Tour";

// each row: the keys that do it (any one of them) and what it does
const KEYS: { where: string; rows: [string[], string][] }[] = [
  {
    where: "어디서나",
    rows: [
      [["F1", "?"], "도움말 열기"],
      [["Esc"], "팝업, 대화상자, 고른 문장 닫기"],
    ],
  },
  {
    where: "논문 읽기",
    rows: [
      [["Ctrl+F"], "논문 안에서 찾기"],
      [["Ctrl+="], "확대"],
      [["Ctrl+-"], "축소"],
      [["Ctrl+휠", "터치패드 핀치"], "커서를 중심으로 확대, 축소"],
      [["Alt+←", "마우스 뒤로 버튼"], "이동하기 전 읽던 곳으로"],
      [["Alt+→", "마우스 앞으로 버튼"], "다시 앞으로"],
    ],
  },
  {
    where: "피드",
    rows: [
      [["J"], "다음 카드"],
      [["K"], "이전 카드"],
      [["A"], "라이브러리에 추가"],
      [["L"], "나중에"],
      [["X"], "관심 없음"],
      [["O"], "논문 보기 (추가한 논문은 열기)"],
    ],
  },
  {
    where: "그림 크게 보기",
    rows: [
      [["←"], "이전 그림"],
      [["→"], "다음 그림"],
      [["Esc"], "닫기"],
    ],
  },
];

export function HelpDialog(props: { onClose: () => void; onTour: (t: TourName) => void; readerOpen: boolean }) {
  const ref = useDismiss(true, props.onClose);
  useFocusTrap(ref);
  const tour = (t: TourName) => {
    props.onClose();
    props.onTour(t);
  };
  return (
    <div className="modal-back" role="presentation">
      <div
        ref={ref}
        className="modal help"
        role="dialog"
        aria-modal="true"
        aria-label="도움말"
      >
        <div className="modal-head">
          <h2>도움말</h2>
          <IconButton icon="dismiss" label="닫기" size="sm" onClick={props.onClose} />
        </div>

        <section className="help-sec">
          <h3>둘러보기 다시 보기</h3>
          <div className="help-tours">
            <button type="button" className="act" onClick={() => tour("library")}>
              라이브러리
            </button>
            <button type="button" className="act" onClick={() => tour("feed")}>
              피드
            </button>
            <button type="button" className="act" onClick={() => tour("reader")} disabled={!props.readerOpen} title={props.readerOpen ? undefined : "논문을 열면 볼 수 있어요"}>
              논문 읽기
            </button>
          </div>
          {!props.readerOpen && <p>논문 읽기 둘러보기는 논문을 연 상태에서 볼 수 있어요.</p>}
        </section>

        <section className="help-sec">
          <h3>Claude 연결</h3>
          <p>
            갈피는 이 PC에 설치된 Claude Code의 로그인으로 내 Claude 구독을 써요. 로그인은 Anthropic의 로그인 페이지에서 하고, 갈피는 비밀번호나 토큰을 받지도 저장하지도 않아요. 브라우저에 코드가 나오거나 로그인을 마쳤는데도 그대로라면 "Claude Code 창에서 로그인하기"를 눌러 그 창에서 로그인해요. 계정을 바꾸거나 로그아웃하려면 왼쪽 아래 설정을 열어요.
          </p>
        </section>

        <section className="help-sec">
          <h3>폰에서 읽기</h3>
          <p>
            안드로이드 폰의 갈피 앱이 이 PC의 라이브러리와 Claude를 써요. 설정에서 "폰에서 이 PC의 갈피 쓰기"를 켜고 "폰 연결하기"의 QR 코드를 폰 앱으로 찍으면 연결돼요. 폰과 PC 모두 같은 계정으로 Tailscale에 로그인해 있어야 하고, 요약과 질문은 PC가 켜져 있을 때 돼요. 폰에서 한 번 연 논문은 폰에 저장돼서 PC가 꺼져 있어도 읽을 수 있어요.
          </p>
        </section>

        <section className="help-sec">
          <h3>논문 읽기</h3>
          <p>
            논문을 열면 Claude가 한 번 읽고 핵심 주장, 절별 요약, 먼저 생각해 볼 질문을 만들어요. 중요한 문장은 색으로 칠해져요.
          </p>
          <ul className="help-legend">
            <li>
              <i className="sw res" />
              결과
            </li>
            <li>
              <i className="sw meth" />
              방법
            </li>
            <li>
              <i className="sw nov" />
              새로운 점
            </li>
            <li>
              <i className="sw lim" />
              한계 (점선 밑줄)
            </li>
          </ul>
          <p>
            문장을 누르면 고를 수 있고, 고른 문장으로 바로 묻거나 풀어 쓰거나 번역할 수 있어요. 풀어 쓰기와 번역은 문장 옆에 메모로 남아요. 메모 안에서 이어서 물으면 답도 그 메모에 쌓이고, 다른 곳을 누르면 메모는 여백의 작은 표시로 접혀서 언제든 다시 펼칠 수 있어요. 누른 문장은 지금 읽는 곳으로도 표시돼요. 인용 번호를 누르면 참고문헌을 찾아 보여 주고, 라이브러리에 넣거나 왜 인용했는지 물을 수 있어요.
          </p>
          <p>
            페이지 오른쪽 여백의 갈피끈은 읽던 줄을 가리켜요. 스크롤하면 화면 위에서 3분의 1쯤 내려온 줄을 읽는 중으로 보고, 문장을 누르면 그 문장으로 바로 옮겨요. 문장을 누른 뒤에는 화면 반 넘게 스크롤할 때까지 누른 곳을 지켜요. 집중을 켜면 지금 읽는 절이나 문단만 남고 나머지는 흐려져요. 다른 곳의 그림과 표도 흐려지지만, 읽는 곳에서 말하는 그림과 표는 남아요.
          </p>
          <p>
            설명 팝업은 논문 위에 붙인 메모처럼 논문을 확대하면 같이 커지고 줄이면 같이 작아져요. 제목 줄을 잡아 옮기고 오른쪽 아래 모서리를 끌어 크기를 바꿀 수 있어요. 팝업 오른쪽 위의 T로 모든 팝업의 글씨 크기를 한꺼번에 조절해요.
          </p>
          <p>
            그림, 표, 번호가 붙은 식마다 왼쪽 위에 G가 떠 있어요. 누르면 Claude가 직접 보고 설명해요. 그림과 표는 무엇을 보여 주는지, 어떻게 읽는지, 핵심 결과와 조심할 점을 알려 줘요. 식은 무엇을 계산하는지와 기호마다의 뜻을 풀어 줘요. 본문에서 그 그림, 표, 식을 말하는 문장으로도 데려가요. 설명 아래에서 더 물으면 Claude가 그림을 다시 보고 답하고, 물은 것은 그 팝업에 남아 G 옆에 개수로 보여요.
          </p>
          <p>
            도우미의 요약 탭 맨 위에는 지금 읽는 절이 따라와요. 그 절이 논문에서 하는 일과 가져갈 점을 읽는 자리에 닿으면 만들고, 다음 절은 미리 준비해 둬요. 번역 메뉴의 논문 전체 번역은 뒤에서 절 순서대로 번역하고, 번역창이 읽는 절을 따라가요.
          </p>
        </section>

        <section className="help-sec">
          <h3>읽기 안내</h3>
          <p>
            논문을 처음 열면 Claude가 먼저 읽고 안내 카드를 10~15장 만들어요. 그 문장에 다다르면 카드가 펼쳐져 여기가 어떤 곳인지, 무엇이 중요한지 말해 주고, 지나가면 여백의 작은 표시로 접혀요. 카드에서 바로 더 물어볼 수도 있어요.
          </p>
          <p>
            결과가 나오기 전에는 어떤 결과일지 먼저 골라 보고, 그 결과에 다다르면 맞았는지 알려 줘요. 오른쪽의 이야기 지도는 카드가 있는 곳을 질문(분홍), 방법(초록), 결과(노랑)로 보여 주고, 누르면 그곳으로 가요. 8시간 넘게 지나 다시 열면 지난번까지의 이야기를 짧게 들려줘요. 모두 설정의 "읽기 안내"에서 하나씩 끌 수 있어요.
          </p>
        </section>

        <section className="help-sec">
          <h3>오늘의 읽기</h3>
          <p>
            하루 목표(한 절, 두 절, 15분, 30분, 한 편 훑기)를 채우면 연속 기록이 이어져요. 7일 연속마다 쉬는 날 카드를 한 장 받아, 목표를 못 채운 날을 메울 수 있어요. 주말을 쉬는 날로 둘 수도 있어요.
          </p>
          <p>
            오늘의 한 절은 오래 손대지 않은 논문에서 5분쯤 걸리는 절을 골라요. 절을 끝까지 읽으면 확인 문제가 나오고, 핵심을 파악한 논문은 3일, 10일, 30일, 90일 뒤 질문 하나로 다시 찾아와요.
          </p>
          <p>논문마다 수준이 붙어요. 조금 읽으면 훑어봄, 요약을 보고 질문하거나 절반 가까이 읽으면 핵심 파악, 끝까지 충분히 읽으면 정독이에요.</p>
        </section>

        <section className="help-sec">
          <h3>마무리와 책갈피</h3>
          <p>
            논문을 다 읽으면 왼쪽 목차 아래의 "마무리하기"를 눌러요. Claude가 논문 전체에서 객관식 문제 다섯 개를 내고, 다섯 문제를 모두 맞혀야 책갈피를 받아요. 틀린 문제는 표시되고, 근거 문장을 다시 읽은 뒤 그 문제만 다시 풀 수 있어요.
          </p>
          <p>
            다 맞히면 이 논문에 남길 메모를 쓰고, 그 메모가 적힌 책갈피를 받아요. 그 논문을 오래 읽고 많이 물어볼수록 종이, 리본, 가죽, 금박 순으로 좋은 책갈피가 돼요. 받은 책갈피는 라이브러리의 책갈피함에 모여요.
          </p>
        </section>

        <section className="help-sec">
          <h3>피드</h3>
          <p>
            라이브러리와 관심 키워드를 보고 매일 새 논문 10편을 골라요. 반응하지 않은 논문은 일주일 동안 남아 있다가 사라지고, 나중에 볼 논문은 직접 빼기 전까지 남아요. 관심 없음을 누를수록 비슷한 논문이 덜 나와요.
          </p>
          <p>
            폰에서는 논문마다 카드 다섯 장으로 보여요. 옆으로 넘기거나 오른쪽을 누르면 다음 장, 위로 넘기면 다음 논문이에요. 카드 글은 Claude가 초록과 그림 설명만 보고 써요.
          </p>
        </section>

        <section className="help-sec">
          <h3>
            <Icon name="keyboard" size={18} />
            단축키
          </h3>
          {KEYS.map((g) => (
            <table key={g.where} className="help-keys">
              <caption>{g.where}</caption>
              <tbody>
                {g.rows.map(([keys, v]) => (
                  <tr key={keys.join() + v}>
                    <th scope="row">
                      <span className="key-set">
                        {keys.map((x, i) => (
                          <span key={x}>
                            {i > 0 && <span className="key-or">또는</span>}
                            <Combo combo={x} />
                          </span>
                        ))}
                      </span>
                    </th>
                    <td>{v}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ))}
        </section>

        <section className="help-sec">
          <h3>문제가 생겼을 때</h3>
          <p>
            요약이나 답이 오지 않으면 왼쪽 아래 상태가 '내 Claude 계정으로 연결됨'인지 먼저 확인해 주세요. 그래도 안 되면 설정의 '오류 기록 복사'를 눌러 기록을 붙여 넣어 알려 주세요.
          </p>
        </section>
      </div>
    </div>
  );
}
