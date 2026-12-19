// Keep a decoded image visible while the next source is loading or seeking.
export function holdVideoFrame(video: HTMLVideoElement, canvas: HTMLCanvasElement) {
  if (video.readyState < 2 || !video.videoWidth || !video.videoHeight) return false;
  const context = canvas.getContext("2d");
  if (!context) return false;
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  context.drawImage(video, 0, 0);
  canvas.hidden = false;
  return true;
}

export function nextVideoFrame(video: HTMLVideoElement, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    let callback: number | undefined;
    let fallback: ReturnType<typeof setTimeout> | undefined;
    const cleanup = () => {
      signal.removeEventListener("abort", abort);
      if (callback !== undefined) video.cancelVideoFrameCallback(callback);
      clearTimeout(fallback);
    };
    const abort = () => { cleanup(); reject(signal.reason); };
    if (signal.aborted) { abort(); return; }
    signal.addEventListener("abort", abort, { once: true });
    const complete = () => { cleanup(); resolve(); };
    if (typeof video.requestVideoFrameCallback === "function") {
      callback = video.requestVideoFrameCallback(complete);
    } else {
      // Older embedded browsers: don't reveal a video while it is still seeking.
      const check = () => {
        if (!video.seeking && video.readyState >= 2) complete();
        else fallback = setTimeout(check, 16);
      };
      fallback = setTimeout(check, 32);
    }
  });
}

function mediaCondition(video: HTMLVideoElement, signal: AbortSignal, ready: () => boolean) {
  return new Promise<void>((resolve, reject) => {
    const events = ["loadedmetadata", "loadeddata", "canplay", "progress", "seeked", "timeupdate"];
    const cleanup = () => {
      events.forEach(event => video.removeEventListener(event, check));
      video.removeEventListener("error", error);
      signal.removeEventListener("abort", abort);
    };
    const check = () => { if (ready()) { cleanup(); resolve(); } };
    const error = () => { cleanup(); reject(new Error("動画を読み込めません")); };
    const abort = () => { cleanup(); reject(signal.reason); };
    if (signal.aborted) { abort(); return; }
    events.forEach(event => video.addEventListener(event, check));
    video.addEventListener("error", error, { once: true });
    signal.addEventListener("abort", abort, { once: true });
    if (video.error) error();
    else check();
  });
}

// Preparation must finish at the requested trim position, not merely at metadata load.
export async function prepareTrim(video: HTMLVideoElement, start: number, end: number, signal: AbortSignal, minBufferSeconds = 0.75) {
  await mediaCondition(video, signal, () => video.readyState >= 1);
  if (Math.abs(video.currentTime - start) > 0.001) video.currentTime = start;
  // OBS can defer additional buffering while a transparent video is paused.
  // The first clip only needs a decoded frame at its trim position to be playable.
  await mediaCondition(video, signal, () => !video.seeking && video.readyState >= (minBufferSeconds > 0 ? 3 : 2) && Math.abs(video.currentTime - start) < 0.04);
  if (minBufferSeconds === 0) return;
  await mediaCondition(video, signal, () => {
    const target = Math.min(end, start + minBufferSeconds);
    for (let i = 0; i < video.buffered.length; i++) {
      if (video.buffered.start(i) <= start + 0.04 && video.buffered.end(i) >= target - 0.04) return true;
    }
    return false;
  });
}
