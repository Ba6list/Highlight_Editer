import { useEffect, useRef, useState } from "react";
import ContinuousPlayback from "./ContinuousPlayback";
import { shouldStart, type ObsControl } from "./obs";
export default function Player() {
  const [control, setControl] = useState<ObsControl | null>(null);
  const [playing, setPlaying] = useState(false),
    [ready, setReady] = useState(false);
  const [manual, setManual] = useState(false);
  const [manualAttempt, setManualAttempt] = useState(0);
  const failureText = useRef("");
  const [done, setDone] = useState(false),
    [message, setMessage] = useState("操作パネルから再生してください");
  const lease = useRef(crypto.randomUUID());
  const current = useRef<ObsControl | null>(null),
    seen = useRef(-1),
    position = useRef(0);
  const wanted = useRef(false),
    lastSuccess = useRef(0),
    failed = useRef(false);
  const reportSequence = useRef(0);
  const pendingReport = useRef<{
    selection: string;
    revision: number;
    status: string;
    item: number;
    error: string;
  } | null>(null);
  const startDeadline = useRef(0);
  const token = new URLSearchParams(location.search).get("token") || "";
  const api = (path: string) =>
    "/api/player/" + path + "?token=" + encodeURIComponent(token);
  const media = (kind: string, id: string) =>
    "/media/" + kind + "/" + id + "?token=" + encodeURIComponent(token);
  async function flushReport() {
    const pending = pendingReport.current;
    if (!pending) return;
    try {
      const response = await fetch(api("report"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(5000),
        body: JSON.stringify({
          lease: lease.current,
          ...pending,
          sequence: ++reportSequence.current,
        }),
      });
      if (response.ok && pendingReport.current === pending)
        pendingReport.current = null;
    } catch {
      // Retry the latest status on the next successful control poll.
    }
  }
  function report(status: string, error = "") {
    const c = current.current;
    if (!c) return;
    pendingReport.current = {
      selection: c.selection,
      revision: c.revision,
      status,
      item: position.current,
      error,
    };
    void flushReport();
  }
  function stop() {
    wanted.current = false;

    position.current = 0;
    startDeadline.current = 0;
    setPlaying(false);
    setReady(false);
    setDone(false);
    setManual(false);
  }
  function fail(error: string) {
    stop();
    failed.current = true;
    failureText.current = error;
    setMessage(error);
    void report("error", error);
  }
  useEffect(() => {
    document.body.classList.add("player-body");
    let cancelled = false,
      registered = false,
      timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        if (!registered) {
          const r = await fetch(api("register"), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ lease: lease.current }),
            signal: AbortSignal.timeout(5000),
          });
          if (!r.ok) {
            const e = (await r.json()) as { error?: string };
            throw Error(e.error || "接続できません");
          }
          const initial = (await r.json()) as { revision: number };
          if (cancelled) return;
          seen.current = initial.revision;
          lastSuccess.current = Date.now();
          registered = true;
        }
        const requestAt = performance.now();
        const r = await fetch(api("control") + "&lease=" + lease.current, {
          cache: "no-store",
          signal: AbortSignal.timeout(5000),
        });
        if (!r.ok)
          throw Error(
            r.status === 401
              ? "再生URLが失効しています"
              : "プレーヤーの接続を確認してください",
          );
        const c = (await r.json()) as ObsControl;
        if (cancelled) return;
        lastSuccess.current = Date.now();
        const previous = current.current;
        const fresh = c.revision > seen.current;
        const start = shouldStart(
          c,
          seen.current,
          lease.current,
          (c.serverTime ?? Date.now()) +
            Math.max(0, performance.now() - requestAt),
        );
        current.current = c;
        setControl(c);
        if (pendingReport.current &&
            (pendingReport.current.selection !== c.selection ||
             pendingReport.current.revision !== c.revision))
          pendingReport.current = null;
        if (!previous || c.selection !== previous.selection) {
          stop();
          failed.current = false;
          setMessage(
            c.snapshot
              ? "動画を読み込み中…"
              : "操作パネルで再生リストを選んでください",
          );
          report("waiting");
          // Loading a selection never implies playback.
        } else if (fresh) {
          stop();
          failed.current = false;
          if (start && c.snapshot) {
            wanted.current = true;
            startDeadline.current = Date.now() + 10000;
            setPlaying(true);
            setMessage("再生準備中…");
          } else {
            setMessage("待機中");
            void report(c.snapshot ? "stopped" : "waiting");
          }
        } else if (failed.current) {
          void report("error", failureText.current);
        } else {
          void flushReport();
        }
        seen.current = Math.max(seen.current, c.revision);
      } catch (e) {
        if (!cancelled) {
          setMessage((e as Error).message);
          if (
            registered &&
            Date.now() - lastSuccess.current > 6000 &&
            !failed.current
          )
            fail("通信が途切れたため停止しました");
        }
      } finally {
        if (!cancelled) timer = setTimeout(poll, 2000);
      }
    }
    void poll();
    const watchdog = setInterval(() => {
      if (
        wanted.current &&
        startDeadline.current &&
        Date.now() > startDeadline.current
      )
        fail("再生準備がタイムアウトしました。停止してから再実行してください");
      if (
        registered &&
        Date.now() - lastSuccess.current > 6000 &&
        !failed.current
      )
        fail("通信が途切れたため停止しました");
    }, 500);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      clearInterval(watchdog);
      document.body.classList.remove("player-body");
    };
  }, [token]);
  return (
    <div className="obs-player">
      {control?.snapshot && (
        <ContinuousPlayback
          key={control.selection + ":" + control.revision + ":" + manualAttempt}
          items={control.snapshot.items}
          loop={control.snapshot.loop}
          playing={playing}
          media={media}
          onReady={() => {
            if (!failed.current && !wanted.current && !done) {
              setMessage("準備完了・操作パネルから再生してください");
              void report("ready");
            }
          }}
          onPlaying={(index) => {
            position.current = index;
            startDeadline.current = 0;
            setReady(true);
            void report("playing");
          }}
          onDone={() => {
            wanted.current = false;
            setPlaying(false);
            setReady(false);
            setDone(true);
            void report("done");
          }}
          onError={(error) => { fail(error); setManual(true); }}
        />
      )}
      {done && control?.snapshot?.endBehavior === "standby" && (
        <div className="obs-standby">
          NOBORI <small>HIGHLIGHTS</small>
        </div>
      )}
      {manual && new URLSearchParams(location.search).has("debug") && (
        <button
          className="player-start"
          onClick={() => {
            setManualAttempt(n => n + 1);
            failed.current = false;
            wanted.current = true;
            setPlaying(true);
            setManual(false);
          }}
        >
          音声付き再生をテスト
        </button>
      )}
      {new URLSearchParams(location.search).has("debug") && (
        <div className="player-debug">
          {message} · {position.current + 1}/{control?.snapshot?.items.length || 0}
        </div>
      )}
    </div>
  );
}
