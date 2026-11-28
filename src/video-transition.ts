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
