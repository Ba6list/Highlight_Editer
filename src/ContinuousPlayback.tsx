import { useEffect, useRef } from "react";
import type { Item } from "./types";
import { prepareTrim } from "./video-transition";

type Props = {
  items: Item[];
  loop: boolean;
  playing: boolean;
  media: (kind: string, id: string) => string;
  onReady?: () => void;
  onPlaying?: (index: number) => void;
  onPosition?: (seconds: number) => void;
  onDone: () => void;
  onError: (message: string) => void;
};

// Each slot retains its source until it leaves the screen. The next slot is
// loaded, buffered and decoded while the current clip is still playing.
export default function ContinuousPlayback(props: Props) {
  const callbacks = useRef(props);
  callbacks.current = props;
  const videos = useRef<(HTMLVideoElement | null)[]>([null, null]);
  const frame = useRef<HTMLImageElement>(null);
  const engine = useRef<{ start: () => void; stop: () => void } | null>(null);
  // A parent remounts this component when the immutable playback selection changes.
  const initial = useRef(props);
  useEffect(() => {
    const { items, loop, media } = initial.current;
    const lifetime = new AbortController();
    const slots: ({ index: number; controller: AbortController; ready: Promise<void> } | undefined)[] = [];
    let active = 0, wanted = false, switching = false, clock = 0;
    let generation = 0;
    const nextIndex = (index: number) => index + 1 < items.length ? index + 1 : loop ? 0 : null;
    const valid = (run: number) => wanted && generation === run && !lifetime.signal.aborted;
    function pauseAll() {
      wanted = false;
      generation++;
      cancelAnimationFrame(clock);
      videos.current.forEach(v => { if (v) { v.pause(); v.muted = true; v.style.opacity = "0"; } });
      if (frame.current) frame.current.hidden = true;
    }
    function assign(slot: number, index: number, initialClip = false) {
      slots[slot]?.controller.abort();
      const controller = new AbortController();
      const video = videos.current[slot]!;
      video.pause();
      video.muted = true;
      video.style.opacity = "0";
      video.src = media("clip", items[index].clipId);
      video.load();
      if (items[index].frameId) { const image = new Image(); image.src = media("frame", items[index].frameId!); }
      const timeout = setTimeout(() => controller.abort(new Error("動画の読み込みがタイムアウトしました")), 20000);
      const ready = prepareTrim(video, items[index].start, items[index].end, controller.signal, initialClip ? 0 : 0.75)
        .finally(() => clearTimeout(timeout));
      // A failed lookahead is surfaced when that clip is needed, not as an
      // unhandled rejection while another clip is on air.
      void ready.catch(() => {});
      slots[slot] = { index, controller, ready };
    }
    function warm(slot: number, run: number) {
      const entry = slots[slot];
      if (!entry) return;
      const video = videos.current[slot]!;
      const warmup = (async () => {
        await entry.ready;
        if (!valid(run) || slot === active) return;
        // Hidden videos can have presentation callbacks throttled by the browser.
        // play() warms the decoder; seeked/canplay then confirm the paused start.
        await video.play();
        video.pause();
        if (slots[slot] !== entry || !valid(run)) return;
        await prepareTrim(video, items[entry.index].start, items[entry.index].end, entry.controller.signal);
      })();
      entry.ready = warmup;
      void warmup.catch(() => {});
    }
    async function switchTo(slot: number, run: number) {
      if (switching || !valid(run)) return;
      switching = true;
      const entry = slots[slot]!;
      const video = videos.current[slot]!;
      const deadline = setTimeout(() => {
        if (valid(run)) { pauseAll(); callbacks.current.onError("次の動画の準備が間に合いません。読み込み直してください"); }
      }, 15000);
      try {
        await entry.ready;
        if (!valid(run)) return;
        // The decoded first frame is already available. Show it in the same
        // browser frame as the outgoing slot is hidden; don't await a new frame.
        const outgoing = videos.current[active]!;
        outgoing.pause();
        outgoing.muted = true;
        outgoing.style.opacity = "0";
        active = slot;
        video.style.opacity = "1";
        video.muted = false;
        const item = items[entry.index];
        if (frame.current) {
          frame.current.hidden = !item.frameId;
          if (item.frameId) frame.current.src = media("frame", item.frameId);
        }
        await video.play();
        if (!valid(run)) { video.pause(); return; }
        callbacks.current.onPlaying?.(entry.index);
        const next = nextIndex(entry.index);
        if (next !== null) {
          const standby = videos.current[1 - slot]!;
          if (slots[1 - slot]?.index !== next || Math.abs(standby.currentTime - items[next].start) > 0.04)
            assign(1 - slot, next);
          warm(1 - slot, run);
        }
        clock = requestAnimationFrame(tick);
      } catch {
        if (valid(run)) { pauseAll(); callbacks.current.onError("動画を再生できません。再生の許可と通信状態を確認してください"); }
      } finally {
        clearTimeout(deadline);
        switching = false;
      }
    }
    function tick() {
      if (!wanted || lifetime.signal.aborted) return;
      const entry = slots[active];
      if (!entry) return;
      const video = videos.current[active]!;
      // RAF avoids the coarse (often 250ms) timeupdate cut timing.
      if (video.ended || video.currentTime >= items[entry.index].end - 0.016) {
        const next = nextIndex(entry.index);
        if (next === null) { pauseAll(); callbacks.current.onDone(); return; }
        video.pause(); // never play beyond the selected trim end
        void switchTo(1 - active, generation);
      } else clock = requestAnimationFrame(tick);
    }
    if (items.length) {
      assign(0, 0, true);
      const next = nextIndex(0);
      if (next !== null) assign(1, next);
      void slots[0]!.ready.then(() => {
        if (!wanted && !lifetime.signal.aborted) callbacks.current.onReady?.();
      }).catch((error) => {
        if (!wanted && !lifetime.signal.aborted) {
          callbacks.current.onError(error instanceof Error ? error.message : "動画を読み込めません");
        }
      });
    }
    engine.current = {
      start: () => {
        if (wanted || !items.length) return;
        wanted = true;
        const run = ++generation;
        void switchTo(active, run);
      },
      stop: pauseAll,
    };
    return () => {
      lifetime.abort();
      pauseAll();
      slots.forEach(slot => slot?.controller.abort());
      engine.current = null;
    };
  }, []);
  useEffect(() => {
    if (props.playing) engine.current?.start();
    else engine.current?.stop();
  }, [props.playing]);
  return <div className="continuous-playback">
    {[0, 1].map(slot => <video key={slot} ref={v => { videos.current[slot] = v; }} preload="auto" playsInline muted onTimeUpdate={e => { if (e.currentTarget.style.opacity === "1") callbacks.current.onPosition?.(e.currentTarget.currentTime); }} />)}
    <img ref={frame} className="continuous-frame" alt="" hidden />
  </div>;
}
