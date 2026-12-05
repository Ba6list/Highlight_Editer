import { spawn } from "node:child_process";
import { createReadStream } from "node:fs";
import { mkdtemp, rm, writeFile, stat, open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";

export function segmentArgs(item, clip, frame, output, hasAudio) {
  const frames = Math.round((item.end - item.start) * 30),
    duration = frames / 30;
  if (!Number.isFinite(duration) || frames < 1) throw Error("Invalid trim");
  const args = [
    "-hide_banner",
    "-loglevel",
    "error",
    "-nostdin",
    "-y",
    "-ss",
    String(item.start),
    "-i",
    clip,
  ];
  let frameInput = 1;
  if (!hasAudio) {
    args.push("-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo");
    frameInput = 2;
  }
  if (frame) args.push("-loop", "1", "-i", frame);
  const video =
    "[0:v]setpts=PTS-STARTPTS,scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2:black,setsar=1,fps=30,format=yuv420p[v]";
  const overlay = frame
    ? `;[${frameInput}:v]scale=1920:1080,format=rgba[png];[v][png]overlay=0:0:shortest=1:format=auto[out]`
    : "";
  const audio = `;[${hasAudio ? "0" : "1"}:a]asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo,apad,atrim=duration=${duration}[audio]`;
  args.push(
    "-filter_complex",
    video + overlay + audio,
    "-map",
    frame ? "[out]" : "[v]",
    "-map",
    "[audio]",
    "-frames:v",
    String(frames),
    "-t",
    String(duration),
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-crf",
    "20",
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "pcm_s16le",
    "-ar",
    "48000",
    "-ac",
    "2",
    output,
  );
  return args;
}
export function run(command, args, capture = false) {
  return new Promise((resolve, reject) => {
    // FFmpeg metadata and temporary source details must not appear in public Actions logs.
    const child = spawn(command, args, {
      stdio: ["ignore", capture ? "pipe" : "ignore", "ignore"],
    });
    let output = "";
    if (capture)
      child.stdout.on("data", (d) => {
        output += d;
        if (output.length > 1000000) child.kill();
      });
    child.on("error", () => reject(Error("Media tool unavailable")));
    child.on("exit", (code) =>
      code === 0 ? resolve(output) : reject(Error("Media processing failed")),
    );
  });
}
export async function probe(path) {
  return JSON.parse(
    await run(
      "ffprobe",
      [
        "-v",
        "error",
        "-show_entries",
        "format=duration:stream=codec_type",
        "-of",
        "json",
        path,
      ],
      true,
    ),
  );
}
export async function renderMovie(job, dir, sources) {
  const paths = [];
  for (let index = 0; index < job.draft.items.length; index++) {
    const item = job.draft.items[index],
      clip = sources.clips[item.clipId],
      frame = item.frameId ? sources.frames[item.frameId] : null;
    if (!clip || (item.frameId && !frame)) throw Error("Source missing");
    const info = await probe(clip),
      output = join(dir, "segment-" + index + ".mkv");
    await run(
      "ffmpeg",
      segmentArgs(
        item,
        clip,
        frame,
        output,
        info.streams.some((s) => s.codec_type === "audio"),
      ),
    );
    paths.push(output);
  }
  const list = join(dir, "concat.txt");
  // The names are generated here, never taken from clip titles or user input.
  await writeFile(
    list,
    paths.map((_, i) => `file 'segment-${i}.mkv'`).join("\n"),
  );
  const output = join(dir, "completed.mp4");
  await run("ffmpeg", [
    "-hide_banner",
    "-loglevel",
    "error",
    "-nostdin",
    "-y",
    "-f",
    "concat",
    "-safe",
    "1",
    "-i",
    list,
    "-map",
    "0:v:0",
    "-map",
    "0:a:0",
    "-c:v",
    "copy",
    "-c:a",
    "aac",
    "-b:a",
    "192k",
    "-movflags",
    "+faststart",
    output,
  ]);
  const size = (await stat(output)).size,
    info = await probe(output),
    duration = Number(info.format.duration);
  if (
    size > 2 * 1024 ** 3 ||
    !Number.isFinite(duration) ||
    Math.abs(duration - job.duration) >= 0.3
  )
    throw Error("Output validation failed");
  const hash = createHash("md5");
  for await (const bytes of createReadStream(output)) hash.update(bytes);
  return { path: output, bytes: size, duration, md5: hash.digest("hex") };
}
async function main() {
  const origin = process.env.STUDIO_ORIGIN;
  if (!origin || !origin.startsWith("https://"))
    throw Error("Studio origin missing");
  const capability = await fetch(origin + "/api/render/status");
  if (capability.status === 404 || capability.status === 401) return;
  if (!capability.ok || (await capability.json()).enabled !== true)
    throw Error("Archive renderer is not enabled");
  const identityURL = new URL(process.env.ACTIONS_ID_TOKEN_REQUEST_URL);
  identityURL.searchParams.set("audience", origin + "/playlist-renderer");
  const identityResponse = await fetch(identityURL, {
    headers: {
      Authorization: "Bearer " + process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN,
    },
  });
  if (!identityResponse.ok) throw Error("Workflow identity unavailable");
  const { value: identity } = await identityResponse.json();
  const claim = await fetch(origin + "/api/render/claim", {
    method: "POST",
    headers: { Authorization: "Bearer " + identity },
  });
  // A workflow pushed for review remains inert until the approved Worker is deployed.
  if (claim.status === 404) return;
  if (!claim.ok) throw Error("Cannot claim archive job");
  const { job } = await claim.json();
  if (!job) {
    console.log("No completed movies waiting for creation.");
    return;
  }
  const dir = await mkdtemp(join(tmpdir(), "nobori-render-"));
  const request = async (path, init = {}) => {
    const response = await fetch(
      origin + "/api/render/jobs/" + job.id + "/" + path,
      {
        ...init,
        headers: { ...init.headers, Authorization: "Bearer " + job.token },
      },
    );
    if (!response.ok) throw Error("Archive service request failed");
    return response;
  };
  try {
    const sources = { clips: {}, frames: {} };
    for (const [kind, entries] of [
      ["clip", job.clips],
      ["frame", job.frames],
    ]) {
      for (const entry of entries) {
        if (!/^[a-f0-9-]+$/.test(entry.id))
          throw Error("Invalid source identifier");
        const response = await request("source/" + kind + "/" + entry.id),
          path = join(
            dir,
            kind + "-" + entry.id + (kind === "clip" ? ".mp4" : ".png"),
          );
        const file = await open(path, "w");
        let total = 0;
        try {
          for await (const bytes of response.body) {
            total += bytes.length;
            if (total > 1024 ** 3) throw Error("Source too large");
            await file.write(bytes);
          }
        } finally {
          await file.close();
        }
        sources[kind === "clip" ? "clips" : "frames"][entry.id] = path;
      }
    }
    const output = await renderMovie(job, dir, sources);
    await request("upload/start", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        bytes: output.bytes,
        md5: output.md5,
        duration: output.duration,
      }),
    });
    let part = 0;
    for await (const bytes of createReadStream(output.path, {
      highWaterMark: 8 * 1024 ** 2,
    })) {
      await request("upload/part/" + ++part, {
        method: "PUT",
        headers: {
          "Content-Type": "application/octet-stream",
          "Content-Length": String(bytes.length),
        },
        body: bytes,
      });
    }
    await request("upload/complete", { method: "POST" });
    console.log(
      "Completed movie created. Drive verification precedes source cleanup.",
    );
  } catch {
    await request("fail", { method: "POST" }).catch(() => {});
    throw Error(
      "Completed movie could not be created. Original clips are retained.",
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
