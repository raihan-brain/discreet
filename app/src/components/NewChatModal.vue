<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { api } from "../lib/api.js";
import { generateChatKey, wrapChatKeyFor, type WrappedChatKey } from "../lib/crypto.js";
import { getLocalPrivateKeyJwk } from "../lib/e2ee.js";
import { useAuthStore } from "../stores/auth.js";
import { useChatStore } from "../stores/chat.js";
import type { ChatDto } from "../types.js";

const emit = defineEmits<{ close: [] }>();
const auth = useAuthStore();
const chat = useChatStore();

interface DirectoryUser {
  id: string;
  displayName: string;
  email: string;
  publicKey: JsonWebKey | null;
}

const users = ref<DirectoryUser[]>([]);
const mode = ref<"dm" | "group">("dm");
const selected = ref<Set<string>>(new Set());
const title = ref("");
const error = ref("");
const busy = ref(false);

const others = computed(() => users.value.filter((u) => u.id !== auth.user?.id));

onMounted(async () => {
  const res = await api<{ users: DirectoryUser[] }>("GET", "/users");
  users.value = res.users;
});

function setMode(m: "dm" | "group"): void {
  mode.value = m;
  selected.value = new Set();
}

function toggle(id: string): void {
  const next = new Set(selected.value);
  if (next.has(id)) next.delete(id);
  else if (mode.value === "dm") next.clear(), next.add(id);
  else next.add(id);
  selected.value = next;
}

// Encryption is possible when every member (incl. me) has published a public
// key and this device holds an unlocked private key.
const canEncrypt = computed(() => {
  if (selected.value.size === 0 || getLocalPrivateKeyJwk() === null) return false;
  const memberIds = new Set([auth.user!.id, ...selected.value]);
  return users.value
    .filter((u) => memberIds.has(u.id))
    .every((u) => u.publicKey !== null);
});

async function buildEncryptedKeys(): Promise<
  Array<{ userId: string; encryptedKey: WrappedChatKey }>
> {
  const memberIds = new Set([auth.user!.id, ...selected.value]);
  const members = users.value.filter((u) => memberIds.has(u.id));
  const chatKey = await generateChatKey();
  return Promise.all(
    members.map(async (m) => ({
      userId: m.id,
      encryptedKey: await wrapChatKeyFor(m.publicKey!, chatKey),
    })),
  );
}

async function create(): Promise<void> {
  error.value = "";
  busy.value = true;
  try {
    const encryptedKeys = canEncrypt.value ? await buildEncryptedKeys() : undefined;
    const body =
      mode.value === "dm"
        ? { type: "dm" as const, userId: [...selected.value][0]!, encryptedKeys }
        : {
            type: "group" as const,
            title: title.value.trim(),
            memberIds: [...selected.value],
            encryptedKeys,
          };
    const res = await api<{ chat: ChatDto }>("POST", "/chats", body);
    if (!chat.chats.some((c) => c.id === res.chat.id)) {
      chat.chats = [res.chat, ...chat.chats];
    }
    await chat.openChat(res.chat.id);
    emit("close");
  } catch (err) {
    error.value = err instanceof Error ? err.message : "failed to create chat";
  } finally {
    busy.value = false;
  }
}

const canCreate = computed(() =>
  mode.value === "dm"
    ? selected.value.size === 1
    : selected.value.size >= 1 && title.value.trim().length > 0,
);

const tabClass = (active: boolean) =>
  active
    ? "btn"
    : "inline-flex cursor-pointer items-center justify-center rounded-[10px] border border-edge px-3.5 py-2 text-dim transition-colors hover:bg-panel-2 hover:text-ink";
</script>

<template>
  <div
    class="fixed inset-0 z-10 grid place-items-center bg-black/55"
    @click.self="emit('close')"
  >
    <div
      class="flex max-h-[80vh] w-[420px] flex-col gap-3 rounded-2xl border border-edge bg-panel p-5.5"
    >
      <h2 class="text-[19px] font-bold">New chat</h2>

      <div class="grid grid-cols-2 gap-1.5">
        <button :class="tabClass(mode === 'dm')" @click="setMode('dm')">Direct</button>
        <button :class="tabClass(mode === 'group')" @click="setMode('group')">
          Group
        </button>
      </div>

      <input
        v-if="mode === 'group'"
        v-model="title"
        class="input"
        placeholder="Group name"
        maxlength="80"
      />

      <div class="flex min-h-20 flex-col gap-1 overflow-y-auto">
        <button
          v-for="u in others"
          :key="u.id"
          class="flex cursor-pointer justify-between gap-2.5 rounded-[10px] border px-3 py-2 text-left hover:bg-panel-2"
          :class="selected.has(u.id) ? 'border-accent bg-panel-2' : 'border-edge'"
          @click="toggle(u.id)"
        >
          <span>{{ u.displayName }}</span>
          <span class="truncate text-xs leading-6 text-dim">{{ u.email }}</span>
        </button>
        <p v-if="others.length === 0" class="text-center text-[13px] text-dim">
          Nobody else has joined yet — send an invite first.
        </p>
      </div>

      <p v-if="selected.size > 0" class="text-xs" :class="canEncrypt ? 'text-online' : 'text-dim'">
        <template v-if="canEncrypt">🔒 This chat will be end-to-end encrypted.</template>
        <template v-else>
          ⚠ Not encrypted — a selected member hasn't set up encryption keys yet
          (they get keys automatically on their next sign-in).
        </template>
      </p>

      <p v-if="error" class="text-[13px] text-danger">{{ error }}</p>
      <div class="flex justify-end gap-2">
        <button class="btn btn-ghost" @click="emit('close')">Cancel</button>
        <button class="btn" :disabled="!canCreate || busy" @click="create">
          Create
        </button>
      </div>
    </div>
  </div>
</template>
