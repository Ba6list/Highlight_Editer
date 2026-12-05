import type { Env, Draft } from "./types";
import { assert, json, body, audit } from "./core";
import { z } from "zod";
import { rendererIdentity, tokenHash } from "./render-auth";
export interface ArchiveJob {
  id: string;
  playlist_id: string;
  version: number;
  title: string;
  draft: string;
  duration: number;
  status: string;
  attempts: number;
  attempt: string;
  upload_id: string | null;
  r2_key: string | null;
  bytes: number;
  md5: string;
  output_clip_id: string | null;
  lease_until: number;
}
// Static playlist membership does not defer expiry. Actual playback still has a short grace period.
export const idleArchiveSQL = `NOT EXISTS(SELECT 1 FROM playback_clip_leases l WHERE l.clip_id=clips.id AND l.expires>unixepoch('subsec')*1000)
 AND NOT EXISTS(SELECT 1 FROM obs_clips oc JOIN obs_runtime r ON r.id=1 JOIN obs_control o ON o.id=1 WHERE oc.clip_id=clips.id AND r.seen>unixepoch('subsec')*1000-15000 AND (r.status='playing' OR (o.action='play' AND o.issued>unixepoch('subsec')*1000-10000)))`;
export async function cancelMissingPlaylistArchives(e: Env) {
  const abandoned = await e.DB.prepare(
    "SELECT id,upload_id,r2_key FROM playlist_archives WHERE output_clip_id IS NULL AND status NOT IN ('complete','cancelled') AND NOT EXISTS(SELECT 1 FROM playlists p WHERE p.id=playlist_id) LIMIT 5",
  ).all<{ id: string; upload_id: string | null; r2_key: string | null }>();
  for (const job of abandoned.results) {
    await e.DB.prepare(
      "UPDATE playlist_archives SET status='cancelled',token_hash=NULL,lease_until=0,updated=? WHERE id=? AND output_clip_id IS NULL",
    )
      .bind(Date.now(), job.id)
      .run();
    if (job.upload_id && job.r2_key) {
      try {
        await e.MEDIA.resumeMultipartUpload(job.r2_key, job.upload_id).abort();
      } catch {}
    }
  }
}
export async function queuePlaylistArchives(e: Env) {
  await cancelMissingPlaylistArchives(e);
  const lists = await e.DB.prepare(
    `SELECT p.* FROM playlists p WHERE NOT EXISTS(SELECT 1 FROM playlist_archives a WHERE a.playlist_id=p.id AND a.version=p.version)
    AND EXISTS(SELECT 1 FROM draft_clip_refs d JOIN clips c ON c.id=d.clip_id WHERE d.playlist_id=p.id AND c.kind='source' AND c.archive_at<=?) ORDER BY p.updated LIMIT 5`,
  )
    .bind(Date.now())
    .all<{ id: string; version: number; title: string; draft: string }>();
  for (const p of lists.results) {
    const draft = JSON.parse(p.draft) as Draft;
    if (!draft.items.length) continue;
    const duration = draft.items.reduce(
        (sum, i) => sum + Math.round((i.end - i.start) * 30) / 30,
        0,
      ),
      id = crypto.randomUUID(),
      t = Date.now();
    // Capture sources and edit version atomically; an edit racing the enqueue is retried on the next tick.
    await e.DB.batch([
      e.DB.prepare(
        `INSERT OR IGNORE INTO playlist_archives(id,playlist_id,version,title,draft,duration,created,updated,status,error)
        SELECT ?,id,version,title,draft,?,?,?,CASE WHEN ?>7200 OR EXISTS(SELECT 1 FROM draft_clip_refs d JOIN clips c ON c.id=d.clip_id WHERE d.playlist_id=playlists.id AND (c.status<>'ready' OR c.r2_key IS NULL)) THEN 'error' ELSE 'queued' END,
        CASE WHEN ?>7200 THEN '完成動画は2時間以内に分けてください' WHEN EXISTS(SELECT 1 FROM draft_clip_refs d JOIN clips c ON c.id=d.clip_id WHERE d.playlist_id=playlists.id AND (c.status<>'ready' OR c.r2_key IS NULL)) THEN '元動画を復元してから再試行してください' ELSE NULL END
        FROM playlists WHERE id=? AND version=?`,
      ).bind(id, duration, t, t, duration, duration, p.id, p.version),
      e.DB.prepare(
        `INSERT OR IGNORE INTO archive_sources SELECT ?,c.id,c.r2_key FROM clips c JOIN draft_clip_refs d ON d.clip_id=c.id WHERE d.playlist_id=? AND c.r2_key IS NOT NULL AND EXISTS(SELECT 1 FROM playlist_archives WHERE id=?)`,
      ).bind(id, p.id, id),
      e.DB.prepare(
        `INSERT OR IGNORE INTO archive_frames SELECT ?,f.id,f.r2_key FROM frames f JOIN draft_frame_refs d ON d.frame_id=f.id WHERE d.playlist_id=? AND EXISTS(SELECT 1 FROM playlist_archives WHERE id=?)`,
      ).bind(id, p.id, id),
    ]);
  }
}
export async function finishPlaylistArchives(e: Env) {
  await e.DB.prepare(
    "UPDATE playlist_archives SET status='error',token_hash=NULL,error='動画作成が中断しました。再試行してください',updated=? WHERE status='rendering' AND attempts>=3 AND lease_until<?",
  )
    .bind(Date.now(), Date.now())
    .run();
  const interrupted = await e.DB.prepare(
    "SELECT id,r2_key FROM clips WHERE status='deleting' AND lease_owner='archive-cleanup' AND lease_until<? LIMIT 3",
  )
    .bind(Date.now())
    .all<{ id: string; r2_key: string }>();
  for (const c of interrupted.results) {
    const exists = c.r2_key && (await e.MEDIA.head(c.r2_key));
    await e.DB.prepare(
      "UPDATE clips SET status=?,r2_key=CASE WHEN ?='deleted' THEN NULL ELSE r2_key END,lease_owner=NULL,lease_until=0,updated=? WHERE id=? AND lease_owner='archive-cleanup'",
    )
      .bind(
        exists ? "ready" : "deleted",
        exists ? "ready" : "deleted",
        Date.now(),
        c.id,
      )
      .run();
  }
  await e.DB.prepare(
    `UPDATE playlist_archives SET status='complete',error=NULL,updated=? WHERE status='transferring' AND EXISTS(SELECT 1 FROM clips c WHERE c.id=output_clip_id AND c.status='archived' AND c.drive_id IS NOT NULL)`,
  )
    .bind(Date.now())
    .run();
  const due = await e.DB.prepare(
    `SELECT id,r2_key FROM clips WHERE kind='source' AND status='ready' AND archive_at<=? AND lease_until<? AND r2_key IS NOT NULL
    AND EXISTS(SELECT 1 FROM archive_sources s JOIN playlist_archives a ON a.id=s.job_id WHERE s.clip_id=clips.id AND a.status='complete')
    AND NOT EXISTS(SELECT 1 FROM archive_sources s JOIN playlist_archives a ON a.id=s.job_id WHERE s.clip_id=clips.id AND a.status NOT IN ('complete','cancelled'))
    AND NOT EXISTS(SELECT 1 FROM draft_clip_refs d JOIN playlists p ON p.id=d.playlist_id WHERE d.clip_id=clips.id AND NOT EXISTS(SELECT 1 FROM playlist_archives a WHERE a.playlist_id=p.id AND a.version=p.version AND a.status='complete'))
    AND ${idleArchiveSQL} LIMIT 3`,
  )
    .bind(Date.now(), Date.now())
    .all<{ id: string; r2_key: string }>();
  for (const clip of due.results) {
    // The temporary deleting status prevents new editors/players from acquiring the source.
    const acquired = await e.DB.prepare(
      `UPDATE clips SET status='deleting',lease_until=?,lease_owner=? WHERE id=? AND status='ready' AND lease_until<? AND ${idleArchiveSQL} RETURNING r2_key`,
    )
      .bind(Date.now() + 90000, "archive-cleanup", clip.id, Date.now())
      .first<{ r2_key: string }>();
    if (!acquired) continue;
    try {
      // Recheck latest drafts after acquiring the clip; new edits cannot acquire a deleting clip.
      const missing = await e.DB.prepare(
        `SELECT 1 FROM draft_clip_refs d JOIN playlists p ON p.id=d.playlist_id WHERE d.clip_id=? AND NOT EXISTS(SELECT 1 FROM playlist_archives a WHERE a.playlist_id=p.id AND a.version=p.version AND a.status='complete') LIMIT 1`,
      )
        .bind(clip.id)
        .first();
      if (missing) {
        await e.DB.prepare(
          "UPDATE clips SET status='ready',lease_until=0,lease_owner=NULL WHERE id=?",
        )
          .bind(clip.id)
          .run();
        continue;
      }
      await e.MEDIA.delete(acquired.r2_key);
      await e.DB.prepare(
        "UPDATE clips SET status='deleted',r2_key=NULL,error=NULL,updated=?,lease_until=0,lease_owner=NULL WHERE id=? AND lease_owner='archive-cleanup'",
      )
        .bind(Date.now(), clip.id)
        .run();
      await audit(e, "自動処理", "archive-source:delete:" + clip.id);
    } catch {
      await e.DB.prepare(
        "UPDATE clips SET status='ready',lease_until=0,lease_owner=NULL,error='元動画の削除を再試行します' WHERE id=? AND lease_owner='archive-cleanup'",
      )
        .bind(clip.id)
        .run();
    }
  }
}
export async function archiveJobs(e: Env) {
  return (
    await e.DB.prepare(
      `SELECT a.id,a.playlist_id,a.version,a.title,a.status,a.duration,a.created,a.updated,COALESCE(a.error,c.error) AS error,c.drive_id,c.bytes FROM playlist_archives a LEFT JOIN clips c ON c.id=a.output_clip_id ORDER BY a.created DESC LIMIT 200`,
    ).all()
  ).results;
}
async function authenticatedJob(req: Request, e: Env, id: string) {
  const token = req.headers.get("authorization")?.replace(/^Bearer /, "") || "";
  assert(token.length > 20 && token.length < 200, 401, "作業キーが必要です");
  const job = await e.DB.prepare(
    "SELECT * FROM playlist_archives WHERE id=? AND token_hash=? AND lease_until>? AND status='rendering'",
  )
    .bind(id, await tokenHash(token), Date.now())
    .first<ArchiveJob>();
  assert(job, 401, "作業の有効期限が切れています");
  return job;
}
export async function renderRoute(req: Request, e: Env) {
  const path = new URL(req.url).pathname;
  if (path === "/api/render/status" && req.method === "GET")
    return json({ enabled: true });
  if (path === "/api/render/claim" && req.method === "POST") {
    await rendererIdentity(req, e.APP_ORIGIN + "/playlist-renderer");
    const token = crypto.randomUUID() + crypto.randomUUID(),
      attempt = crypto.randomUUID(),
      t = Date.now();
    const job = await e.DB.prepare(
      `UPDATE playlist_archives SET status='rendering',attempt=?,token_hash=?,lease_until=?,attempts=attempts+1,updated=?,error=NULL
      WHERE id=(SELECT id FROM playlist_archives WHERE (status IN ('queued','retry') OR status='rendering' AND lease_until<?) AND retry_at<? AND attempts<3 ORDER BY created LIMIT 1) RETURNING *`,
    )
      .bind(attempt, await tokenHash(token), t + 3600000, t, t, t)
      .first<ArchiveJob>();
    if (!job) return json({ job: null });
    if (job.upload_id && job.r2_key) {
      try {
        await e.MEDIA.resumeMultipartUpload(job.r2_key, job.upload_id).abort();
      } catch {}
      await e.MEDIA.delete(job.r2_key);
    }
    await e.DB.prepare(
      "UPDATE playlist_archives SET upload_id=NULL,r2_key=NULL,bytes=NULL,md5=NULL WHERE id=? AND attempt=?",
    )
      .bind(job.id, attempt)
      .run();
    const clips = (
      await e.DB.prepare(
        "SELECT clip_id AS id FROM archive_sources WHERE job_id=?",
      )
        .bind(job.id)
        .all()
    ).results;
    const frames = (
      await e.DB.prepare(
        "SELECT frame_id AS id FROM archive_frames WHERE job_id=?",
      )
        .bind(job.id)
        .all()
    ).results;
    return json({
      job: {
        id: job.id,
        title: job.title,
        draft: JSON.parse(job.draft),
        duration: job.duration,
        clips,
        frames,
        token,
      },
    });
  }
  const m = path.match(/^\/api\/render\/jobs\/([a-f0-9-]+)\/(.+)$/);
  assert(m, 404, "作業が見つかりません");
  const job = await authenticatedJob(req, e, m[1]),
    operation = m[2];
  const source = operation.match(/^source\/(clip|frame)\/([a-f0-9-]+)$/);
  if (source && req.method === "GET") {
    const row = await e.DB.prepare(
      source[1] === "clip"
        ? "SELECT r2_key FROM archive_sources WHERE job_id=? AND clip_id=?"
        : "SELECT r2_key FROM archive_frames WHERE job_id=? AND frame_id=?",
    )
      .bind(job.id, source[2])
      .first<{ r2_key: string }>();
    assert(row, 404, "この作業の素材ではありません");
    const object = await e.MEDIA.get(row.r2_key);
    assert(object, 409, "元の素材が見つかりません");
    return new Response(object.body, {
      headers: {
        "Content-Length": String(object.size),
        "Cache-Control": "no-store",
      },
    });
  }
  if (operation === "fail" && req.method === "POST") {
    await e.DB.prepare(
      "UPDATE playlist_archives SET status=CASE WHEN attempts<3 THEN 'retry' ELSE 'error' END,error='完成動画の作成に失敗しました。再試行してください',retry_at=?,lease_until=0,token_hash=NULL,updated=? WHERE id=? AND attempt=?",
    )
      .bind(Date.now() + 300000, Date.now(), job.id, job.attempt)
      .run();
    return json({ ok: true });
  }
  if (operation === "upload/start" && req.method === "POST") {
    const input = await body(
      req,
      z.object({
        bytes: z
          .number()
          .int()
          .min(1)
          .max(2 * 1024 ** 3),
        md5: z.string().regex(/^[a-f0-9]{32}$/),
        duration: z.number().positive(),
      }),
    );
    assert(
      Math.abs(input.duration - job.duration) < 0.3,
      409,
      "完成動画の長さが一致しません",
    );
    assert(!job.upload_id, 409, "アップロードは開始済みです");
    const used = await e.DB.prepare(
      "SELECT (SELECT COALESCE(SUM(bytes),0) FROM clips WHERE r2_key IS NOT NULL)+(SELECT COALESCE(SUM(bytes),0) FROM frames)+(SELECT COALESCE(SUM(bytes),0) FROM playlist_archives WHERE status='rendering' AND upload_id IS NOT NULL) AS bytes",
    ).first<{ bytes: number }>();
    const limit = await e.DB.prepare(
      "SELECT value FROM config WHERE key='r2_limit_bytes'",
    ).first<{ value: string }>();
    assert(
      (used?.bytes || 0) + input.bytes < Number(limit?.value || 8589934592),
      409,
      "完成動画を一時保存する容量が不足しています。元動画は保持しています",
    );
    const key = "exports/" + job.id + "/" + job.attempt + ".mp4",
      upload = await e.MEDIA.createMultipartUpload(key, {
        httpMetadata: { contentType: "video/mp4" },
      });
    const updated = await e.DB.prepare(
      "UPDATE playlist_archives SET upload_id=?,r2_key=?,bytes=?,md5=?,updated=? WHERE id=? AND attempt=? AND status='rendering' AND lease_until>?",
    )
      .bind(
        upload.uploadId,
        key,
        input.bytes,
        input.md5,
        Date.now(),
        job.id,
        job.attempt,
        Date.now(),
      )
      .run();
    if (!updated.meta.changes) {
      await upload.abort();
      assert(false, 409, "作業が更新されました");
    }
    return json({ ok: true, chunk: 8 * 1024 ** 2 });
  }
  const part = operation.match(/^upload\/part\/(\d+)$/);
  if (part && req.method === "PUT") {
    assert(
      job.upload_id && job.r2_key && req.body,
      409,
      "アップロードを開始してください",
    );
    const number = Number(part[1]),
      length = Number(req.headers.get("Content-Length"));
    assert(
      number >= 1 && number <= 256 && length > 0 && length <= 8 * 1024 ** 2,
      400,
      "動画チャンクが不正です",
    );
    const bytes = await req.arrayBuffer();
    assert(bytes.byteLength === length, 400, "容量が一致しません");
    const uploaded = await e.MEDIA.resumeMultipartUpload(
      job.r2_key,
      job.upload_id,
    ).uploadPart(number, bytes);
    await e.DB.prepare(
      "INSERT OR REPLACE INTO archive_parts SELECT ?,?,?,?,? WHERE EXISTS(SELECT 1 FROM playlist_archives WHERE id=? AND attempt=? AND status='rendering' AND lease_until>?)",
    )
      .bind(
        job.id,
        job.attempt,
        number,
        uploaded.etag,
        length,
        job.id,
        job.attempt,
        Date.now(),
      )
      .run();
    return json({ ok: true });
  }
  if (operation === "upload/complete" && req.method === "POST") {
    assert(job.upload_id && job.r2_key, 409, "アップロードがありません");
    const parts = (
      await e.DB.prepare(
        "SELECT part AS partNumber,etag,bytes FROM archive_parts WHERE job_id=? AND attempt=? ORDER BY part",
      )
        .bind(job.id, job.attempt)
        .all<{ partNumber: number; etag: string; bytes: number }>()
    ).results;
    assert(
      parts.length > 0 &&
        parts.every(
          (p, i) =>
            p.partNumber === i + 1 &&
            (i === parts.length - 1 || p.bytes >= 5 * 1024 ** 2),
        ) &&
        parts.reduce((n, p) => n + p.bytes, 0) === job.bytes,
      409,
      "アップロードが未完了です",
    );
    const previous = await e.MEDIA.head(job.r2_key);
    if (!previous)
      await e.MEDIA.resumeMultipartUpload(job.r2_key, job.upload_id).complete(
        parts.map((p) => ({ partNumber: p.partNumber, etag: p.etag })),
      );
    const head = await e.MEDIA.head(job.r2_key);
    assert(head?.size === job.bytes, 409, "完成動画の保存容量が一致しません");
    const id = crypto.randomUUID(),
      t = Date.now();
    const completed = await e.DB.batch([
      e.DB.prepare(
        `INSERT INTO clips(id,request_key,title,created,updated,status,duration,r2_key,bytes,archive_at,kind,content_md5) SELECT ?,?,?,?,?,'ready',?,?,?,?,'playlist_export',? WHERE EXISTS(SELECT 1 FROM playlist_archives WHERE id=? AND attempt=? AND status='rendering' AND lease_until>?)`,
      ).bind(
        id,
        "playlist-export:" + job.id,
        job.title + "_v" + job.version,
        t,
        t,
        job.duration,
        job.r2_key,
        job.bytes,
        t,
        job.md5,
        job.id,
        job.attempt,
        t,
      ),
      e.DB.prepare(
        "UPDATE playlist_archives SET status='transferring',output_clip_id=?,lease_until=0,token_hash=NULL,updated=? WHERE id=? AND attempt=? AND status='rendering' AND EXISTS(SELECT 1 FROM clips WHERE id=?)",
      ).bind(id, t, job.id, job.attempt, id),
    ]);
    assert(
      completed[0].meta.changes && completed[1].meta.changes,
      409,
      "作業が更新されました。完成動画の登録を中止しました",
    );
    await e.DB.prepare("DELETE FROM archive_parts WHERE job_id=?")
      .bind(job.id)
      .run();
    return json({ ok: true });
  }
  assert(false, 404, "操作が見つかりません");
}
