// Connecting Galpi to the reader's Claude account, and the first screen of a new install.
// The sign-in itself happens on Anthropic's page: Galpi starts Claude Code's sign-in and watches
// for it to finish. No password, code or token passes through Galpi. When Anthropic's page shows a
// code to paste, the reader signs in in Claude Code's own window instead and pastes it there.
import { useEffect, useState } from "react";
import { api } from "../engine";
import type { AuthStatus } from "../types";
import { Icon, Wordmark } from "../ui";

const INSTALL = "irm https://claude.ai/install.ps1 | iex";

export function accountLabel(a: AuthStatus | null): string {
  const acc = a?.account ?? {};
  return acc.email || acc.emailAddress || acc.accountEmail || acc.orgName || acc.organizationName || "";
}

/** While a sign-in is open, check every two seconds whether it finished. While signed out, check
 *  again whenever the reader comes back to Galpi's window, so a sign-in done elsewhere (in Claude
 *  Code's window or in PowerShell) shows without restarting Galpi. */
export function useSignInWatch(auth: AuthStatus | null, refresh: () => Promise<unknown>) {
  const waiting = auth?.signin?.state === "waiting";
  const signedOut = !!auth && !auth.loggedIn;
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(refresh, 2000);
    return () => clearInterval(t);
  }, [waiting, refresh]);
  useEffect(() => {
    if (!signedOut) return;
    const back = () => {
      if (document.visibilityState === "visible") refresh();
    };
    window.addEventListener("focus", back);
    document.addEventListener("visibilitychange", back);
    return () => {
      window.removeEventListener("focus", back);
      document.removeEventListener("visibilitychange", back);
    };
  }, [signedOut, refresh]);
}

/** Everything needed to connect Claude, for whatever state the PC is in. */
export function SignInPanel(props: { auth: AuthStatus | null; onRefresh: () => Promise<unknown>; compact?: boolean }) {
  const { auth } = props;
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [checking, setChecking] = useState(false);
  const sign = auth?.signin;
  const start = async (console = false) => {
    setError(null);
    try {
      await api.login(console);
      await props.onRefresh();
    } catch (e) {
      setError((e as Error).message);
      await props.onRefresh();
    }
  };
  const recheck = async () => {
    setChecking(true);
    await props.onRefresh();
    setChecking(false);
  };

  if (!auth) {
    return <p className="si-line">Claude Code를 확인하는 중이에요.</p>;
  }
  if (auth.loggedIn) {
    const who = accountLabel(auth);
    return (
      <p className="si-done">
        <Icon name="checkmark_circle_filled" size={20} />
        <span>{who ? `${who} 계정으로 연결됐어요.` : "Claude 계정으로 연결됐어요."}</span>
      </p>
    );
  }
  if (auth.reason === "missing_cli" || auth.reason === "npm_only") {
    return (
      <div className="si">
        <p className="si-line">
          {auth.reason === "npm_only"
            ? "이 PC에는 npm으로 설치한 Claude Code만 있어요. 갈피는 Windows에서 이 방식의 Claude Code를 실행할 수 없어서, 네이티브 버전이 필요해요."
            : "갈피는 이 PC에 설치된 Claude Code를 통해 내 Claude 구독을 써요. 먼저 Claude Code를 설치해 주세요."}
        </p>
        <p className="si-line">Windows PowerShell을 열고 아래 명령을 붙여 넣어 실행하면 설치돼요.</p>
        <div className="si-cmd">
          <code>{INSTALL}</code>
          <button
            type="button"
            className="act"
            onClick={async () => {
              await navigator.clipboard.writeText(INSTALL).catch(() => {});
              setCopied(true);
              setTimeout(() => setCopied(false), 1600);
            }}
          >
            <Icon name="copy" size={16} />
            {copied ? "복사했어요" : "복사"}
          </button>
        </div>
        <div className="si-actions">
          <button type="button" className="primary" onClick={recheck} disabled={checking}>
            {checking ? "확인하는 중이에요" : "설치했어요, 다시 확인"}
          </button>
        </div>
      </div>
    );
  }
  if (sign?.state === "waiting") {
    return (
      <div className="si">
        <p className="si-line si-wait" role="status">
          <span className="si-spin" aria-hidden="true" />
          {sign.console
            ? "열린 Claude Code 창의 안내를 따라 로그인해 주세요. 브라우저에 코드가 나오면 복사해서 그 창에 붙여 넣고 Enter를 누르면 돼요. 끝나면 여기가 저절로 바뀌어요."
            : "브라우저에 열린 Anthropic 페이지에서 로그인하고 승인(Authorize)까지 누르면 여기가 저절로 바뀌어요."}
        </p>
        {!sign.console && (
          <div className="si-help">
            <span>브라우저에 코드가 나왔거나, 로그인을 마쳤는데 그대로인가요?</span>
            <button type="button" className="inline-link" onClick={() => start(true)}>
              Claude Code 창에서 로그인하기
            </button>
          </div>
        )}
        <div className="si-actions">
          <button type="button" className="ghost" onClick={recheck} disabled={checking}>
            {checking ? "확인하는 중이에요" : "로그인했어요, 다시 확인"}
          </button>
          <button
            type="button"
            className="ghost"
            onClick={async () => {
              await api.cancelLogin().catch(() => {});
              await props.onRefresh();
            }}
          >
            취소
          </button>
        </div>
      </div>
    );
  }
  const failed = !!error || sign?.state === "failed";
  const unread = !failed && auth.reason?.startsWith("status failed") ? auth.reason.replace(/^status failed:\s*/, "") : null;
  return (
    <div className="si">
      {unread !== null && (
        <p className="si-line" role="alert" style={{ color: "var(--warn)" }}>
          Claude Code의 로그인 상태를 읽지 못했어요. 이미 로그인했다면 갈피를 다시 켜 보고, 그래도 같으면 이 내용을 알려 주세요: {unread}
        </p>
      )}
      {!props.compact && (
        <p className="si-line">로그인은 Anthropic의 로그인 페이지에서 해요. 갈피는 비밀번호나 토큰을 받지도, 저장하지도 않아요. 질문과 요약은 내 Claude 구독 한도 안에서 처리돼요.</p>
      )}
      {failed && (
        <p className="si-line si-error" role="alert">
          {error || sign?.error}
        </p>
      )}
      <div className="si-actions">
        <button type="button" className="primary" onClick={() => start(false)}>
          <Icon name="person" size={18} />
          Claude로 로그인
        </button>
        {failed && (
          <button type="button" className="ghost" onClick={() => start(true)}>
            Claude Code 창에서 로그인하기
          </button>
        )}
      </div>
    </div>
  );
}

/** The first screen of a new install: what Galpi is, connecting Claude, then the first paper. */
export function Welcome(props: {
  auth: AuthStatus | null;
  onRefresh: () => Promise<unknown>;
  onAddPdf: () => void;
  onDone: (tour: boolean) => void;
}) {
  const ok = !!props.auth?.loggedIn;
  return (
    <div className="welcome" role="dialog" aria-modal="true" aria-label="갈피 시작하기">
      <div className="welcome-col">
        <div className="welcome-mark">
          <Wordmark height={56} />
        </div>
        <h1>논문 PDF를 그대로 펴 놓고 읽는 곳</h1>
        <p className="welcome-lead">
          중요한 문장에는 결과, 방법, 새로운 점, 한계별로 색이 칠해지고, 읽다가 막히는 문장은 바로 Claude에게 물을 수 있어요. 매일 한 절씩 읽는 습관과 새 논문 피드도 함께 있어요.
        </p>

        <section className="welcome-step" aria-label="Claude 계정 연결">
          <h2>
            <span className="welcome-n">1</span>Claude 계정 연결
          </h2>
          <SignInPanel auth={props.auth} onRefresh={props.onRefresh} />
        </section>

        <section className={`welcome-step ${ok ? "" : "later"}`} aria-label="첫 논문 열기">
          <h2>
            <span className="welcome-n">2</span>첫 논문 열기
          </h2>
          <p className="si-line">PDF 파일이나 폴더를 갈피 창에 끌어 놓아도 라이브러리에 들어가요.</p>
          <div className="si-actions">
            <button
              type="button"
              className={ok ? "primary" : "ghost"}
              onClick={() => {
                props.onDone(true);
                props.onAddPdf();
              }}
            >
              <Icon name="document_add" size={18} />
              PDF 추가
            </button>
            <button type="button" className="ghost" onClick={() => props.onDone(true)}>
              라이브러리 둘러보기
            </button>
          </div>
        </section>

        <button type="button" className="welcome-skip inline-link" onClick={() => props.onDone(false)}>
          {ok ? "안내 없이 시작하기" : "로그인은 나중에 하기"}
        </button>
      </div>
    </div>
  );
}
