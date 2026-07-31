import { query } from "../db.js";
import { ApiError } from "../lib/errors.js";
import { publish } from "../ws/pubsub.js";
import { toFriendDto, type FriendDto, type FriendRow } from "../types.js";

function orderPair(a: string, b: string): [string, string] {
  return a < b ? [a, b] : [b, a];
}

export async function getFriends(userId: string): Promise<FriendDto[]> {
  const res = await query<FriendRow>(
    `select u.id, u.display_name,
       (m.muter_id is not null) as is_muted,
       m.expires_at as muted_until
     from friendships f
     join users u on u.id = case when f.user_id_a = $1 then f.user_id_b else f.user_id_a end
     left join mutes m on m.muter_id = $1 and m.muted_id = u.id
       and (m.expires_at is null or m.expires_at > now())
     where f.user_id_a = $1 or f.user_id_b = $1
     order by u.display_name`,
    [userId],
  );
  return res.rows.map(toFriendDto);
}

export async function addFriend(userId: string, friendId: string): Promise<void> {
  if (userId === friendId) throw new ApiError(400, "cannot friend yourself");
  const exists = await query("select 1 from users where id = $1", [friendId]);
  if (!exists.rowCount) throw new ApiError(404, "unknown user");

  const [a, b] = orderPair(userId, friendId);
  const ins = await query(
    `insert into friendships (user_id_a, user_id_b, created_by) values ($1, $2, $3)
     on conflict do nothing`,
    [a, b, userId],
  );
  if (!ins.rowCount) throw new ApiError(409, "already friends");
  publish({ recipients: [friendId], event: { type: "friend.added", userId } });
}

export async function removeFriend(userId: string, friendId: string): Promise<void> {
  const [a, b] = orderPair(userId, friendId);
  const del = await query(
    "delete from friendships where user_id_a = $1 and user_id_b = $2",
    [a, b],
  );
  if (!del.rowCount) throw new ApiError(404, "not friends");
  publish({ recipients: [friendId], event: { type: "friend.removed", userId } });
}
