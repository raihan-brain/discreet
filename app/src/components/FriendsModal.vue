<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { api } from "../lib/api.js";
import { generateChatKey, wrapChatKeyFor, type WrappedChatKey } from "../lib/crypto.js";
import { getLocalPrivateKeyJwk } from "../lib/e2ee.js";
import { useAuthStore } from "../stores/auth.js";
import { useChatStore } from "../stores/chat.js";
import { useFriendsStore, type MuteDuration } from "../stores/friends.js";
import type { ChatDto } from "../types.js";

const emit = defineEmits<{ close: [] }>();
const auth = useAuthStore();
const chat = useChatStore();
const friendsStore = useFriendsStore();

interface DirectoryUser {
  id: string;
  displayName: string;
  email: string;
  publicKey: JsonWebKey | null;
}

const tab = ref<"friends" | "add" | "muted">("friends");
const directory = ref<DirectoryUser[]>([]);
const error = ref("");
const busy = ref(false);

onMounted(async () => {
  const res = await api<{ users: DirectoryUser[] }>("GET", "/users");
  directory.value = res.users;
});

const nonFriends = computed(() => {
  const friendIds = new Set(friendsStore.friends.map((f) => f.id));
  return directory.value.filter((u) => u.id !== auth.user?.id && !friendIds.has(u.id));
});

async function run(fn: () => Promise<void>): Promise<void> {
  error.value = "";
  busy.value = true;
  try {
    await fn();
  } catch (err) {
    error.value = err instanceof Error ? err.message : "something went wrong";
  } finally {
    busy.value = false;
  }
}

const add = (userId: string) => run(() => friendsStore.addFriend(userId));

const remove = (userId: string, label: string) =>
  run(async () => {
    if (!confirm(`Remove ${label} from your friends?`)) return;
    await friendsStore.removeFriend(userId);
  });

const applyMute = (userId: string, duration: MuteDuration) =>
  run(() => friendsStore.mute(userId, duration));

const unmute = (userId: string) => run(() => friendsStore.unmute(userId));

function onMuteSelect(userId: string, event: Event): void {
  const value = (event.target as HTMLSelectElement).value;
  if (value) void applyMute(userId, value as MuteDuration);
}

function formatUntil(iso: string | null): string {
  return iso === null ? "indefinitely" : `until ${new Date(iso).toLocaleString()}`;
}

// Opens (or creates) a DM with a friend, matching NewChatModal's encryption
// logic so a first message started from here is encrypted whenever possible.
const message = (userId: string) =>
  run(async () => {
    const target = directory.value.find((u) => u.id === userId);
    const self = directory.value.find((u) => u.id === auth.user?.id);
    let encryptedKeys: Array<{ userId: string; encryptedKey: WrappedChatKey }> | undefined;
    if (target?.publicKey && self?.publicKey && getLocalPrivateKeyJwk() !== null) {
      const chatKey = await generateChatKey();
      encryptedKeys = await Promise.all(
        [self, target].map(async (u) => ({
          userId: u.id,
          encryptedKey: await wrapChatKeyFor(u.publicKey!, chatKey),
        })),
      );
    }
    const res = await api<{ chat: ChatDto }>("POST", "/chats", {
      type: "dm",
      userId,
      encryptedKeys,
    });
    if (!chat.chats.some((c) => c.id === res.chat.id)) {
      chat.chats = [res.chat, ...chat.chats];
    }
    await chat.openChat(res.chat.id);
    emit("close");
  });

const tabClass = (active: boolean) =>
  active
    ? "btn"
    : "inline-flex cursor-pointer items-center justify-center rounded-[10px] border border-edge px-3 py-1.5 text-xs text-dim transition-colors hover:bg-panel-2 hover:text-ink";
</script>

<template>
  <div
    class="fixed inset-0 z-10 grid place-items-center bg-black/55"
    @click.self="emit('close')"
  >
    <div
      class="flex max-h-[80vh] w-[440px] flex-col gap-3 overflow-y-auto rounded-2xl border border-edge bg-panel p-5.5"
    >
      <h2 class="text-[19px] font-bold">Friends</h2>

      <div class="grid grid-cols-3 gap-1.5">
        <button :class="tabClass(tab === 'friends')" @click="tab = 'friends'">Friends</button>
        <button :class="tabClass(tab === 'add')" @click="tab = 'add'">Add</button>
        <button :class="tabClass(tab === 'muted')" @click="tab = 'muted'">Muted</button>
      </div>

      <!-- friends list -->
      <div v-if="tab === 'friends'" class="flex min-h-20 flex-col gap-1">
        <div
          v-for="f in friendsStore.friends"
          :key="f.id"
          class="flex items-center gap-2 rounded-[10px] border border-edge px-3 py-1.5"
        >
          <span class="min-w-0 flex-1 truncate text-sm">{{ f.displayName }}</span>
          <template v-if="f.isMuted">
            <span class="text-[11px] text-dim">🔇 {{ formatUntil(f.mutedUntil) }}</span>
            <button
              class="cursor-pointer text-xs text-dim hover:text-ink"
              :disabled="busy"
              @click="unmute(f.id)"
            >
              unmute
            </button>
          </template>
          <select
            v-else
            class="input w-auto cursor-pointer px-1.5 py-1 text-xs"
            :disabled="busy"
            @change="onMuteSelect(f.id, $event)"
          >
            <option value="" selected>Mute…</option>
            <option value="1h">1 hour</option>
            <option value="1d">1 day</option>
            <option value="forever">Until I unmute</option>
          </select>
          <button
            class="cursor-pointer text-xs text-dim hover:text-ink"
            :disabled="busy"
            @click="message(f.id)"
          >
            message
          </button>
          <button
            class="cursor-pointer text-xs text-dim hover:text-danger"
            :disabled="busy"
            @click="remove(f.id, f.displayName)"
          >
            remove
          </button>
        </div>
        <p v-if="friendsStore.friends.length === 0" class="text-center text-[13px] text-dim">
          No friends yet — add someone from the "Add" tab.
        </p>
      </div>

      <!-- add friend -->
      <div v-else-if="tab === 'add'" class="flex min-h-20 flex-col gap-1 overflow-y-auto">
        <button
          v-for="u in nonFriends"
          :key="u.id"
          class="flex cursor-pointer justify-between rounded-[10px] border border-edge px-3 py-1.5 text-left text-sm hover:bg-panel-2"
          :disabled="busy"
          @click="add(u.id)"
        >
          <span>{{ u.displayName }}</span>
          <span class="text-xs text-dim">+ add</span>
        </button>
        <p v-if="nonFriends.length === 0" class="text-center text-[13px] text-dim">
          Everyone in the directory is already your friend.
        </p>
      </div>

      <!-- muted (includes muted non-friends, orphaned after unfriending) -->
      <div v-else class="flex min-h-20 flex-col gap-1">
        <div
          v-for="m in friendsStore.mutes"
          :key="m.userId"
          class="flex items-center gap-2 rounded-[10px] border border-edge px-3 py-1.5"
        >
          <span class="min-w-0 flex-1 truncate text-sm">{{ m.displayName }}</span>
          <span class="text-[11px] text-dim">🔇 {{ formatUntil(m.expiresAt) }}</span>
          <button
            class="cursor-pointer text-xs text-dim hover:text-ink"
            :disabled="busy"
            @click="unmute(m.userId)"
          >
            unmute
          </button>
        </div>
        <p v-if="friendsStore.mutes.length === 0" class="text-center text-[13px] text-dim">
          Nobody muted.
        </p>
      </div>

      <p v-if="error" class="text-[13px] text-danger">{{ error }}</p>
      <div class="flex justify-end gap-2">
        <button class="btn btn-ghost" @click="emit('close')">Close</button>
      </div>
    </div>
  </div>
</template>
