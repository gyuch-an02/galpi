// Reading on the phone: the PC side. A switch lets paired phones use this PC's Galpi over Tailscale,
// and a dialog shows the one-time QR code that pairs a phone.
import { useEffect, useRef, useState } from "react";
import QRCode from "qrcode";
import { api } from "../engine";
import type { RemoteStatus } from "../types";
import { IconButton, Toggle, useDismiss, useFocusTrap } from "../ui";
import { openExternal } from "../lib/open";

/** where the phone app's installer always is: the newest release's Galpi.apk */
export const APK_URL = "https://github.com/gyuch-an02/galpi/releases/latest/download/Galpi.apk";

export function pairLink(st: RemoteStatus): string | null {
  if (!st.address || !st.code) return null;
  const q = new URLSearchParams({ h: st.address, p: String(st.port), c: st.code.code, n: st.pc });
  return `galpi://pair?${q}`;
}

function useQr(text: string | null) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let dead = false;
    if (!text) return setSrc(null);
    // dark modules on a white plate in both themes: cameras need the contrast
    QRCode.toDataURL(text, { margin: 2, width: 480, errorCorrectionLevel: "M", color: { dark: "#111111", light: "#ffffff" } }).then(
      (u) => !dead && setSrc(u),
      () => !dead && setSrc(null),
    );
    return () => {
      dead = true;
    };
  }, [text]);
  return src;
}

const ago = (t: number) => {
  const d = new Date(t * 1000);
  const today = new Date().toDateString() === d.toDateString();
  return today ? d.toLocaleTimeString("ko-KR", { hour: "numeric", minute: "2-digit" }) : d.toLocaleDateString("ko-KR", { month: "long", day: "numeric" });
};

/** In the settings: the switch and where things stand. */
export function PhoneSettings(props: { onPair: () => void }) {
  const [st, setSt] = useState<RemoteStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  useEffect(() => {
    api.remote().then(setSt, () => setSt(null));
  }, []);
  if (!st) return null;
  return (
    <>
      <h3 style={{ marginTop: 4 }}>폰에서 읽기</h3>
      <Toggle
        label="폰에서 이 PC의 갈피 쓰기"
        checked={st.enabled}
        disabled={busy}
        onChange={async (v) => {
          setBusy(true);
          try {
            setSt(await api.setRemote(v));
            setMsg("");
          } catch (e) {
            setMsg((e as Error).message);
          }
          setBusy(false);
        }}
      />
      <p className="line" style={{ margin: 0 }}>
        {!st.enabled
          ? "켜면 Tailscale로 연결한 폰에서 이 PC의 라이브러리와 Claude를 써요. PC와 갈피가 켜져 있을 때만 돼요."
          : st.error
            ? st.error
            : st.listening
              ? `Tailscale 주소 ${st.address}에서 폰을 기다려요. 연결된 폰 ${st.devices.length}대.`
              : "Tailscale 주소를 찾는 중이에요."}
      </p>
      {msg && <p className="line" style={{ margin: 0 }}>{msg}</p>}
      {st.enabled && (
        <button type="button" className="action" onClick={props.onPair} disabled={!st.listening}>
          폰 연결하기
        </button>
      )}
    </>
  );
}

/** The pairing dialog: a one-time QR code, the phones that are paired, and where to get the app. */
export function PhoneDialog(props: { onClose: () => void }) {
  const ref = useDismiss(true, props.onClose);
  useFocusTrap(ref);
  const [st, setSt] = useState<RemoteStatus | null>(null);
  const [err, setErr] = useState("");
  const [now, setNow] = useState(() => Date.now() / 1000);
  const known = useRef<Set<string> | null>(null);
  const [joined, setJoined] = useState<string | null>(null);

  const fresh = async () => {
    try {
      setSt(await api.remoteCode());
      setErr("");
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  useEffect(() => {
    fresh();
  }, []);
  // a phone that pairs shows up here; the code it used is gone
  useEffect(() => {
    const t = window.setInterval(async () => {
      setNow(Date.now() / 1000);
      const s = await api.remote().catch(() => null);
      if (!s) return;
      if (known.current) {
        const added = s.devices.find((d) => !known.current!.has(d.id));
        if (added) setJoined(added.name);
      }
      known.current = new Set(s.devices.map((d) => d.id));
      setSt(s);
    }, 2500);
    return () => window.clearInterval(t);
  }, []);

  const link = st ? pairLink(st) : null;
  const qr = useQr(link);
  const apkQr = useQr(APK_URL);
  const left = st?.code ? Math.max(0, Math.round((st.code.until - now) / 60)) : 0;

  return (
    <div className="modal-back" role="presentation">
      <div ref={ref} className="modal phone-dialog" role="dialog" aria-modal="true" aria-label="폰 연결하기">
        <div className="modal-head">
          <h2>폰 연결하기</h2>
          <IconButton icon="dismiss" label="닫기" size="sm" onClick={props.onClose} />
        </div>
        <div className="phone-pair">
          <div className="qr">
            {qr && left > 0 ? <img src={qr} alt="폰의 갈피 앱으로 찍을 연결 QR 코드" /> : <span className="qr-empty">{err || (st && !st.code ? "코드가 지났어요" : "코드를 만드는 중이에요")}</span>}
          </div>
          <div className="phone-steps">
            {joined ? (
              <p className="phone-ok" role="status">
                {joined}을(를) 연결했어요. 이제 폰에서 이 PC의 라이브러리를 열 수 있어요.
              </p>
            ) : null}
            <ol>
              <li>폰에 Tailscale을 깔고 이 PC와 같은 계정으로 로그인해요.</li>
              <li>폰의 갈피 앱에서 "QR 코드 찍기"를 누르고 이 QR 코드를 찍어요.</li>
            </ol>
            <p className="line">처음 켤 때 Windows 방화벽이 galpi-engine을 허용할지 물으면 허용해 주세요. 막혀 있으면 폰이 PC에 닿지 못해요.</p>
            {st?.code && left > 0 && (
              <p className="line">
                QR 코드는 {left}분 동안, 한 번만 쓸 수 있어요. 찍을 수 없으면 앱에 주소 {st.address}:{st.port}와 코드 {st.code.code}를 넣어요.
              </p>
            )}
            <button type="button" className="act" onClick={fresh}>
              새 코드 만들기
            </button>
          </div>
        </div>

        <h3>연결된 폰</h3>
        {st && st.devices.length ? (
          <ul className="phone-list">
            {st.devices.map((d) => (
              <li key={d.id}>
                <span className="name">{d.name}</span>
                <span className="when">마지막 접속 {ago(d.lastSeen)}</span>
                <button type="button" className="act" onClick={async () => setSt(await api.revokeDevice(d.id))}>
                  연결 끊기
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="line">아직 연결한 폰이 없어요.</p>
        )}

        <h3>폰에 갈피 앱이 없다면</h3>
        <div className="phone-apk">
          {apkQr && <img src={apkQr} alt="갈피 안드로이드 앱 설치 파일 QR 코드" />}
          <p className="line">
            안드로이드 폰 카메라로 찍으면 설치 파일을 내려받아요. 설치할 때 폰이 출처를 알 수 없는 앱이라고 물으면 이 파일에 한해 허용해 주세요.{" "}
            <button type="button" className="linkish" onClick={() => openExternal(APK_URL)}>
              주소 열기
            </button>
          </p>
        </div>
      </div>
    </div>
  );
}
