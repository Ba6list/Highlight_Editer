import { test } from "node:test";
import assert from "node:assert/strict";
import {
  segmentArgs,
  renderMovie,
  run,
  probe,
} from "../scripts/playlist-renderer.mjs";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
test("the renderer treats paths and edit ranges as arguments, not shell text", () => {
  const args = segmentArgs(
    { start: 3, end: 5 },
    "/safe/source.mp4",
    "/safe/frame.png",
    "/safe/segment.mkv",
    true,
  );
  assert.ok(args.includes("3"));
  assert.ok(args.includes("60"));
  assert.ok(args.some((s) => s.includes("overlay=0:0")));
  assert.equal(args.at(-1), "/safe/segment.mkv");
  assert.throws(() =>
    segmentArgs({ start: 3, end: 2 }, "x", null, "out", false),
  );
});
test("silent sources receive stereo silence", () => {
  const args = segmentArgs({ start: 0, end: 1 }, "clip", null, "out", false);
  assert.ok(args.includes("anullsrc=r=48000:cl=stereo"));
  assert.ok(args.includes("[audio]"));
});
if (process.env.REQUIRE_FFMPEG === "1")
  assert.equal(
    spawnSync("ffmpeg", ["-version"], { stdio: "ignore" }).status,
    0,
    "FFmpeg integration test must run in CI",
  );
const hasFFmpeg =
  spawnSync("ffmpeg", ["-version"], { stdio: "ignore" }).status === 0;
test(
  "real export keeps order, adds audio and creates one MP4 of the selected duration",
  { skip: !hasFFmpeg },
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "nobori-export-test-"));
    try {
      const first = join(dir, "red.mp4"),
        second = join(dir, "blue.mp4"),
        frame = join(dir, "frame.png");
      await run("ffmpeg", [
        "-y",
        "-f",
        "lavfi",
        "-i",
        "color=c=black@0:s=1920x1080,format=rgba,drawbox=x=0:y=0:w=1920:h=40:color=yellow@1:t=fill:replace=1",
        "-frames:v",
        "1",
        "-threads",
        "1",
        frame,
      ]);
      await run("ffmpeg", [
        "-y",
        "-f",
        "lavfi",
        "-i",
        "color=c=red:s=320x180:r=30:d=1",
        "-an",
        "-c:v",
        "libx264",
        first,
      ]);
      await run("ffmpeg", [
        "-y",
        "-f",
        "lavfi",
        "-i",
        "color=c=blue:s=320x180:r=30:d=1",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=440:duration=1",
        "-c:v",
        "libx264",
        "-c:a",
        "aac",
        "-shortest",
        second,
      ]);
      const result = await renderMovie(
        {
          duration: 1,
          draft: {
            items: [
              { clipId: "red", start: 0.2, end: 0.7, frameId: "border" },
              { clipId: "blue", start: 0.1, end: 0.6, frameId: null },
            ],
          },
        },
        dir,
        { clips: { red: first, blue: second }, frames: { border: frame } },
      );
      assert.ok(result.bytes > 0);
      assert.ok(Math.abs(result.duration - 1) < 0.1);
      assert.match(result.md5, /^[a-f0-9]{32}$/);
      assert.ok(
        (await probe(result.path)).streams.some(
          (s) => s.codec_type === "audio",
        ),
      );
      const pixel = (time, x, y) =>
        spawnSync("ffmpeg", [
          "-v",
          "error",
          "-ss",
          String(time),
          "-i",
          result.path,
          "-frames:v",
          "1",
          "-vf",
          `crop=2:2:${x}:${y},format=rgb24`,
          "-f",
          "rawvideo",
          "pipe:1",
        ]).stdout;
      const red = pixel(0.25, 960, 540),
        blue = pixel(0.75, 960, 540),
        border = pixel(0.25, 960, 10);
      assert.ok(red[0] > 150 && red[2] < 80, "first trim stays red");
      assert.ok(blue[2] > 150 && blue[0] < 80, "second trim stays blue");
      assert.ok(
        border[0] > 150 && border[1] > 150 && border[2] < 100,
        "PNG remains above the video: " +
          Array.from(border.subarray(0, 3)).join(","),
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);
