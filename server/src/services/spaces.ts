import type pg from "pg";
import { query, withTransaction } from "../db.js";
import { ApiError } from "../lib/errors.js";
import { blobStore } from "../lib/blobStore.js";
import { publish } from "../ws/pubsub.js";
import { publishChatCreated } from "./chats.js";
import { toSpaceDto, type SpaceDto, type SpaceRole, type SpaceRow } from "../types.js";

// Role model (deliberately simpler than Discord's bitfields — ADR-002 §9):
//   owner:  everything, incl. delete space, promote/demote admins; cannot leave
//   admin:  create/delete channels, add/remove members, rename space
//   member: chat and leave
// Channel membership is materialized into chat_members so the whole message
// layer (unread, receipts, fanout, search) works unchanged.

const SPACE_SELECT = `
select s.id, s.name, s.owner_id, s.created_at, sm.role as my_role,
  (select json_agg(json_build_object(
       'id', u.id, 'displayName', u.display_name, 'role', sm2.role)
     order by u.display_name)
     from space_members sm2 join users u on u.id = sm2.user_id
     where sm2.space_id = s.id) as members
from spaces s
join space_members sm on sm.space_id = s.id and sm.user_id = $1`;

export async function getSpacesForUser(userId: string): Promise<SpaceDto[]> {
  const res = await query<SpaceRow>(`${SPACE_SELECT} order by s.created_at`, [userId]);
  return res.rows.map(toSpaceDto);
}

export async function getSpaceForUser(
  spaceId: string,
  userId: string,
): Promise<SpaceDto | null> {
  const res = await query<SpaceRow>(`${SPACE_SELECT} and s.id = $2`, [userId, spaceId]);
  const row = res.rows[0];
  return row ? toSpaceDto(row) : null;
}

async function roleOf(spaceId: string, userId: string): Promise<SpaceRole | null> {
  const res = await query<{ role: SpaceRole }>(
    "select role from space_members where space_id = $1 and user_id = $2",
    [spaceId, userId],
  );
  return res.rows[0]?.role ?? null;
}

async function requireRole(
  spaceId: string,
  userId: string,
  allowed: SpaceRole[],
): Promise<SpaceRole> {
  const role = await roleOf(spaceId, userId);
  if (!role) throw new ApiError(403, "not a member of this space");
  if (!allowed.includes(role)) throw new ApiError(403, "insufficient role");
  return role;
}

async function spaceMemberIds(spaceId: string): Promise<string[]> {
  const res = await query<{ user_id: string }>(
    "select user_id from space_members where space_id = $1",
    [spaceId],
  );
  return res.rows.map((r) => r.user_id);
}

async function spaceChannelIds(spaceId: string): Promise<string[]> {
  const res = await query<{ id: string }>("select id from chats where space_id = $1", [
    spaceId,
  ]);
  return res.rows.map((r) => r.id);
}

async function notifySpace(spaceId: string, extraRecipients: string[] = []) {
  const recipients = [...new Set([...(await spaceMemberIds(spaceId)), ...extraRecipients])];
  publish({ recipients, event: { type: "space.updated", spaceId } });
}

/** Blobs aren't covered by FK cascades — purge them before dropping channels. */
async function purgeChannelBlobs(chatIds: string[]): Promise<void> {
  if (chatIds.length === 0) return;
  const res = await query<{ storage_key: string }>(
    "select storage_key from attachments where chat_id = any($1::uuid[])",
    [chatIds],
  );
  await Promise.allSettled(res.rows.map((r) => blobStore.delete(r.storage_key)));
}

async function insertChannel(
  client: pg.PoolClient,
  spaceId: string,
  name: string,
  createdBy: string,
  memberIds: string[],
): Promise<string> {
  const chat = await client.query<{ id: string }>(
    `insert into chats (is_group, title, created_by, space_id)
     values (true, $1, $2, $3) returning id`,
    [name, createdBy, spaceId],
  );
  const chatId = chat.rows[0]!.id;
  for (const userId of memberIds) {
    await client.query(
      "insert into chat_members (chat_id, user_id) values ($1, $2) on conflict do nothing",
      [chatId, userId],
    );
  }
  return chatId;
}

export async function createSpace(
  userId: string,
  name: string,
): Promise<{ space: SpaceDto; generalChatId: string }> {
  const { spaceId, generalChatId } = await withTransaction(async (client) => {
    const space = await client.query<{ id: string }>(
      "insert into spaces (name, owner_id) values ($1, $2) returning id",
      [name, userId],
    );
    const spaceId = space.rows[0]!.id;
    await client.query(
      "insert into space_members (space_id, user_id, role) values ($1, $2, 'owner')",
      [spaceId, userId],
    );
    const generalChatId = await insertChannel(client, spaceId, "general", userId, [userId]);
    return { spaceId, generalChatId };
  });
  await publishChatCreated(generalChatId, [userId]);
  const space = await getSpaceForUser(spaceId, userId);
  return { space: space!, generalChatId };
}

export async function renameSpace(
  actorId: string,
  spaceId: string,
  name: string,
): Promise<SpaceDto> {
  await requireRole(spaceId, actorId, ["owner", "admin"]);
  await query("update spaces set name = $1 where id = $2", [name, spaceId]);
  await notifySpace(spaceId);
  return (await getSpaceForUser(spaceId, actorId))!;
}

export async function deleteSpace(actorId: string, spaceId: string): Promise<void> {
  await requireRole(spaceId, actorId, ["owner"]);
  const memberIds = await spaceMemberIds(spaceId);
  const channelIds = await spaceChannelIds(spaceId);
  await purgeChannelBlobs(channelIds);
  await query("delete from spaces where id = $1", [spaceId]); // cascades all
  publish({ recipients: memberIds, event: { type: "space.removed", spaceId } });
  for (const chatId of channelIds) {
    publish({ recipients: memberIds, event: { type: "chat.deleted", chatId } });
  }
}

export async function createChannel(
  actorId: string,
  spaceId: string,
  name: string,
): Promise<string> {
  await requireRole(spaceId, actorId, ["owner", "admin"]);
  const memberIds = await spaceMemberIds(spaceId);
  const chatId = await withTransaction((client) =>
    insertChannel(client, spaceId, name, actorId, memberIds),
  );
  await publishChatCreated(chatId, memberIds);
  await notifySpace(spaceId);
  return chatId;
}

export async function deleteChannel(
  actorId: string,
  spaceId: string,
  chatId: string,
): Promise<void> {
  await requireRole(spaceId, actorId, ["owner", "admin"]);
  const res = await query<{ id: string }>(
    "select id from chats where id = $1 and space_id = $2",
    [chatId, spaceId],
  );
  if (!res.rows[0]) throw new ApiError(404, "channel not found in this space");
  const memberIds = await spaceMemberIds(spaceId);
  await purgeChannelBlobs([chatId]);
  await query("delete from chats where id = $1", [chatId]);
  publish({ recipients: memberIds, event: { type: "chat.deleted", chatId } });
  await notifySpace(spaceId);
}

export async function addMember(
  actorId: string,
  spaceId: string,
  userId: string,
): Promise<void> {
  await requireRole(spaceId, actorId, ["owner", "admin"]);
  const user = await query("select 1 from users where id = $1", [userId]);
  if (!user.rowCount) throw new ApiError(404, "unknown user");

  const inserted = await withTransaction(async (client) => {
    const ins = await client.query(
      `insert into space_members (space_id, user_id, role) values ($1, $2, 'member')
       on conflict do nothing`,
      [spaceId, userId],
    );
    if (!ins.rowCount) return false;
    // Materialize membership into every channel of the space.
    await client.query(
      `insert into chat_members (chat_id, user_id)
       select id, $2 from chats where space_id = $1
       on conflict do nothing`,
      [spaceId, userId],
    );
    return true;
  });
  if (!inserted) throw new ApiError(409, "already a member");

  // The new member gets each channel (per-recipient DTO) + everyone resyncs.
  for (const chatId of await spaceChannelIds(spaceId)) {
    await publishChatCreated(chatId, [userId]);
  }
  await notifySpace(spaceId);
}

export async function removeMember(
  actorId: string,
  spaceId: string,
  targetId: string,
): Promise<void> {
  const targetRole = await roleOf(spaceId, targetId);
  if (!targetRole) throw new ApiError(404, "not a member");
  if (targetRole === "owner") {
    throw new ApiError(400, "the owner cannot leave or be removed — delete the space instead");
  }
  if (actorId !== targetId) {
    // Removing someone else: admins may remove members; only the owner may
    // remove admins (mirrors Discord's role-hierarchy rule).
    const actorRole = await requireRole(spaceId, actorId, ["owner", "admin"]);
    if (targetRole === "admin" && actorRole !== "owner") {
      throw new ApiError(403, "only the owner can remove an admin");
    }
  }

  const channelIds = await spaceChannelIds(spaceId);
  await withTransaction(async (client) => {
    await client.query(
      "delete from space_members where space_id = $1 and user_id = $2",
      [spaceId, targetId],
    );
    if (channelIds.length) {
      await client.query(
        "delete from chat_members where user_id = $1 and chat_id = any($2::uuid[])",
        [targetId, channelIds],
      );
    }
  });

  // Removed user loses the space + its channels; the rest resync.
  publish({ recipients: [targetId], event: { type: "space.removed", spaceId } });
  for (const chatId of channelIds) {
    publish({ recipients: [targetId], event: { type: "chat.deleted", chatId } });
  }
  await notifySpace(spaceId);
}

export async function setRole(
  actorId: string,
  spaceId: string,
  targetId: string,
  role: "admin" | "member",
): Promise<void> {
  await requireRole(spaceId, actorId, ["owner"]);
  const targetRole = await roleOf(spaceId, targetId);
  if (!targetRole) throw new ApiError(404, "not a member");
  if (targetRole === "owner") throw new ApiError(400, "cannot change the owner's role");
  await query(
    "update space_members set role = $1 where space_id = $2 and user_id = $3",
    [role, spaceId, targetId],
  );
  await notifySpace(spaceId);
}
