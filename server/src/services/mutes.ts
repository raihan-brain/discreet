import { query } from "../db.js";
import { ApiError } from "../lib/errors.js";
import { publish } from "../ws/pubsub.js";
import { toMuteDto, type MuteDto, type MuteRow } from "../types.js";

export type MuteDuration = "1h" | "1d" | "forever";

const DURATION_SECONDS: Record<Exclude<MuteDuration, "forever">, number> = {
  "1h": 3600,
  "1d": 86400,
};

export async function getMutes(userId: string): Promise<MuteDto[]> {
  const res = await query<MuteRow>(
    `select m.muted_id as user_id, u.display_name, m.expires_at
     from mutes m
     join users u on u.id = m.muted_id
     where m.muter_id = $1 and (m.expires_at is null or m.expires_at > now())
     order by u.display_name`,
    [userId],
  );
  return res.rows.map(toMuteDto);
}

export async function muteUser(
  userId: string,
  targetId: string,
  duration: MuteDuration,
): Promise<MuteDto> {
  if (userId === targetId) throw new ApiError(400, "cannot mute yourself");
  const target = await query<{ display_name: string }>(
    "select display_name from users where id = $1",
    [targetId],
  );
  if (!target.rowCount) throw new ApiError(404, "unknown user");

  const res =
    duration === "forever"
      ? await query<{ expires_at: Date | null }>(
          `insert into mutes (muter_id, muted_id, expires_at) values ($1, $2, null)
           on conflict (muter_id, muted_id) do update set expires_at = null, created_at = now()
           returning expires_at`,
          [userId, targetId],
        )
      : await query<{ expires_at: Date | null }>(
          `insert into mutes (muter_id, muted_id, expires_at)
           values ($1, $2, now() + make_interval(secs => $3))
           on conflict (muter_id, muted_id) do update
             set expires_at = now() + make_interval(secs => $3), created_at = now()
           returning expires_at`,
          [userId, targetId, DURATION_SECONDS[duration]],
        );

  const expiresAt = res.rows[0]!.expires_at?.toISOString() ?? null;
  publish({ recipients: [userId], event: { type: "mute.updated", userId: targetId, expiresAt } });
  return { userId: targetId, displayName: target.rows[0]!.display_name, expiresAt };
}

export async function unmuteUser(userId: string, targetId: string): Promise<void> {
  const del = await query(
    "delete from mutes where muter_id = $1 and muted_id = $2",
    [userId, targetId],
  );
  if (!del.rowCount) throw new ApiError(404, "not muted");
  publish({ recipients: [userId], event: { type: "mute.removed", userId: targetId } });
}
