import { describe, expect, it, vi } from "vitest";
import { holdVideoFrame, nextVideoFrame } from "../src/video-transition";

describe("clip transitions", () => {
  it("holds the decoded outgoing image at its native size", () => {
    const drawImage = vi.fn();
    const canvas = { hidden: true, width: 0, height: 0, getContext: () => ({ drawImage }) };
    const video = { readyState: 2, videoWidth: 1920, videoHeight: 1080 };
    holdVideoFrame(video as HTMLVideoElement, canvas as unknown as HTMLCanvasElement);
    expect([canvas.width, canvas.height, canvas.hidden]).toEqual([1920, 1080, false]);
    expect(drawImage).toHaveBeenCalledWith(video, 0, 0);
  });
  it("does not replace the held image with an undecoded frame", () => {
    const getContext = vi.fn();
    holdVideoFrame({ readyState: 1 } as HTMLVideoElement, { getContext } as unknown as HTMLCanvasElement);
    expect(getContext).not.toHaveBeenCalled();
  });
  it("waits for a presented frame instead of only play() resolving", async () => {
    let present: () => void = () => {};
    const video = { requestVideoFrameCallback: vi.fn((cb) => { present = cb; return 7; }), cancelVideoFrameCallback: vi.fn() };
    let revealed = false;
    const promise = nextVideoFrame(video as unknown as HTMLVideoElement, new AbortController().signal).then(() => { revealed = true; });
    await Promise.resolve();
    expect(revealed).toBe(false);
    present();
    await promise;
    expect(revealed).toBe(true);
  });
  it("cancels a pending reveal on stop or a newer selection", async () => {
    const video = { requestVideoFrameCallback: () => 9, cancelVideoFrameCallback: vi.fn() };
    const controller = new AbortController();
    const promise = nextVideoFrame(video as unknown as HTMLVideoElement, controller.signal);
    controller.abort();
    await expect(promise).rejects.toBeDefined();
    expect(video.cancelVideoFrameCallback).toHaveBeenCalledWith(9);
  });
});

describe("preparing trimmed clips", () => {
  it("can prepare an initially paused video once its trimmed frame is decoded", async () => {
    const { prepareTrim } = await import("../src/video-transition");
    const video = Object.assign(new EventTarget(), {
      readyState: 1, currentTime: 0, seeking: true,
      buffered: { length: 0 },
    });
    const promise = prepareTrim(video as unknown as HTMLVideoElement, 38, 54.1, new AbortController().signal, 0);
    await Promise.resolve();
    expect(video.currentTime).toBe(38);
    video.readyState = 2;
    video.seeking = false;
    video.dispatchEvent(new Event("seeked"));
    await expect(promise).resolves.toBeUndefined();
  });
  it("surfaces an already failed media resource instead of waiting for another event", async () => {
    const { prepareTrim } = await import("../src/video-transition");
    const video = Object.assign(new EventTarget(), { readyState: 0, error: { code: 4 } });
    await expect(prepareTrim(video as unknown as HTMLVideoElement, 0, 1, new AbortController().signal, 0)).rejects.toThrow("動画を読み込めません");
  });
  it("surfaces the preparation timeout while waiting for a decode", async () => {
    const { prepareTrim } = await import("../src/video-transition");
    const video = Object.assign(new EventTarget(), { readyState: 0 });
    const controller = new AbortController();
    const promise = prepareTrim(video as unknown as HTMLVideoElement, 0, 1, controller.signal, 0);
    controller.abort(new Error("動画の読み込みがタイムアウトしました"));
    await expect(promise).rejects.toThrow("タイムアウト");
  });
  it("waits for the trim seek and enough buffered media", async () => {
    const { prepareTrim } = await import("../src/video-transition");
    const video = Object.assign(new EventTarget(), {
      readyState: 1, currentTime: 0, seeking: true,
      buffered: { length: 1, start: () => 3, end: () => 3.2 },
    });
    let ready = false;
    const promise = prepareTrim(video as unknown as HTMLVideoElement, 3, 4, new AbortController().signal).then(() => ready = true);
    await Promise.resolve();
    expect(video.currentTime).toBe(3);
    video.readyState = 3;
    video.dispatchEvent(new Event("canplay"));
    await Promise.resolve();
    expect(ready).toBe(false);
    video.seeking = false;
    video.dispatchEvent(new Event("seeked"));
    await Promise.resolve();
    expect(ready).toBe(false);
    video.buffered.end = () => 4;
    video.dispatchEvent(new Event("progress"));
    await promise;
    expect(ready).toBe(true);
  });
  it("cancels a lookahead that belongs to a replaced playlist", async () => {
    const { prepareTrim } = await import("../src/video-transition");
    const video = Object.assign(new EventTarget(), { readyState: 0 });
    const controller = new AbortController();
    const promise = prepareTrim(video as unknown as HTMLVideoElement, 0, 1, controller.signal);
    controller.abort();
    await expect(promise).rejects.toBeDefined();
  });
});
