import { defineStore } from "pinia";
import { ref } from "vue";
import { api } from "../lib/api.js";
import type { FriendDto, MuteDto } from "../types.js";

export type MuteDuration = "1h" | "1d" | "forever";

export const useFriendsStore = defineStore("friends", () => {
  const friends = ref<FriendDto[]>([]);
  const mutes = ref<MuteDto[]>([]);

  function isMuted(userId: string): boolean {
    const m = mutes.value.find((x) => x.userId === userId);
    if (!m) return false;
    return m.expiresAt === null || new Date(m.expiresAt).getTime() > Date.now();
  }

  async function loadFriends(): Promise<void> {
    const res = await api<{ friends: FriendDto[] }>("GET", "/friends");
    friends.value = res.friends;
  }

  async function loadMutes(): Promise<void> {
    const res = await api<{ mutes: MuteDto[] }>("GET", "/mutes");
    mutes.value = res.mutes;
  }

  async function addFriend(userId: string): Promise<void> {
    await api("POST", "/friends", { userId });
    await loadFriends();
  }

  async function removeFriend(userId: string): Promise<void> {
    await api("DELETE", `/friends/${userId}`);
    friends.value = friends.value.filter((f) => f.id !== userId);
  }

  async function mute(userId: string, duration: MuteDuration): Promise<void> {
    const res = await api<{ mute: MuteDto }>("POST", "/mutes", { userId, duration });
    applyMuteUpdated({ userId, expiresAt: res.mute.expiresAt });
  }

  async function unmute(userId: string): Promise<void> {
    await api("DELETE", `/mutes/${userId}`);
    applyMuteRemoved(userId);
  }

  function applyFriendAdded(userId: string): void {
    void userId;
    void loadFriends();
  }

  function applyFriendRemoved(userId: string): void {
    friends.value = friends.value.filter((f) => f.id !== userId);
    applyMuteRemoved(userId);
  }

  function applyMuteUpdated(event: { userId: string; expiresAt: string | null }): void {
    const friend = friends.value.find((f) => f.id === event.userId);
    if (friend) {
      friend.isMuted = true;
      friend.mutedUntil = event.expiresAt;
    }
    const existing = mutes.value.find((m) => m.userId === event.userId);
    if (existing) {
      existing.expiresAt = event.expiresAt;
    } else {
      mutes.value = [
        ...mutes.value,
        {
          userId: event.userId,
          displayName: friend?.displayName ?? "Someone",
          expiresAt: event.expiresAt,
        },
      ];
    }
  }

  function applyMuteRemoved(userId: string): void {
    const friend = friends.value.find((f) => f.id === userId);
    if (friend) {
      friend.isMuted = false;
      friend.mutedUntil = null;
    }
    mutes.value = mutes.value.filter((m) => m.userId !== userId);
  }

  return {
    friends,
    mutes,
    isMuted,
    loadFriends,
    loadMutes,
    addFriend,
    removeFriend,
    mute,
    unmute,
    applyFriendAdded,
    applyFriendRemoved,
    applyMuteUpdated,
    applyMuteRemoved,
  };
});
