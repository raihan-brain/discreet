<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from "vue";
import { useRouter } from "vue-router";
import { useAuthStore } from "../stores/auth.js";
import { useChatStore } from "../stores/chat.js";
import NewChatModal from "../components/NewChatModal.vue";
import InviteModal from "../components/InviteModal.vue";
import MessageItem from "../components/MessageItem.vue";
import SpaceModal from "../components/SpaceModal.vue";
import FriendsModal from "../components/FriendsModal.vue";
import ChatContextMenu from "../components/ChatContextMenu.vue";
import type { ChatDto, MessageDto, SpaceDto } from "../types.js";

const auth = useAuthStore();
const chat = useChatStore();
const router = useRouter();

const draft = ref("");
const showNewChat = ref(false);
const showInvites = ref(false);
const showFriends = ref(false);
const contextMenu = ref<{ x: number; y: number; userId: string; displayName: string } | null>(
  null,
);
// Space modal: undefined = closed, null = create mode, SpaceDto = manage mode.
const spaceModal = ref<SpaceDto | null | undefined>(undefined);
const scroller = ref<HTMLElement | null>(null);
const composer = ref<HTMLTextAreaElement | null>(null);

// -- search ------------------------------------------------------------------
const searchQuery = ref("");
const searchResults = ref<MessageDto[]>([]);
const searching = ref(false);
let searchTimer: ReturnType<typeof setTimeout> | null = null;

watch(searchQuery, (q) => {
  if (searchTimer) clearTimeout(searchTimer);
  if (!q.trim()) {
    searchResults.value = [];
    return;
  }
  searchTimer = setTimeout(async () => {
    searching.value = true;
    try {
      searchResults.value = await chat.searchMessages(q.trim());
    } finally {
      searching.value = false;
    }
  }, 300);
});

async function openResult(m: MessageDto): Promise<void> {
  searchQuery.value = "";
  await chat.openChatAt(m.chatId, m.id);
  await nextTick();
  scroller.value
    ?.querySelector(`[data-mid="${m.id}"]`)
    ?.scrollIntoView({ block: "center" });
}

// -- lifecycle -----------------------------------------------------------------
function onKeydown(e: KeyboardEvent): void {
  if (e.key === "Escape" && lightboxUrl.value) lightboxUrl.value = null;
}

onMounted(() => {
  void chat.init();
  window.addEventListener("keydown", onKeydown);
});
onUnmounted(() => {
  chat.teardown();
  window.removeEventListener("keydown", onKeydown);
});

// Keep the view pinned to the newest message when the open chat updates.
watch(
  () => [chat.activeChatId, chat.activeMessages.length],
  async () => {
    if (chat.highlightMessageId !== null) return; // jumped to a search result
    const el = scroller.value;
    const nearBottom =
      el === null || el.scrollHeight - el.scrollTop - el.clientHeight < 200;
    await nextTick();
    if (scroller.value && nearBottom) {
      scroller.value.scrollTop = scroller.value.scrollHeight;
    }
  },
);

// -- composer -----------------------------------------------------------------
function onComposerInput(): void {
  const el = composer.value;
  if (el) {
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }
  chat.sendTyping();
}

// -- image attachments --------------------------------------------------------
const fileInput = ref<HTMLInputElement | null>(null);
const pendingImage = ref<{ file: File; url: string } | null>(null);
const uploadError = ref("");
const dragOver = ref(false);
const lightboxUrl = ref<string | null>(null);

function stageImage(file: File): void {
  if (!file.type.startsWith("image/")) {
    uploadError.value = "Only image files are supported.";
    return;
  }
  uploadError.value = "";
  if (pendingImage.value) URL.revokeObjectURL(pendingImage.value.url);
  pendingImage.value = { file, url: URL.createObjectURL(file) };
}

function onPickFile(e: Event): void {
  const file = (e.target as HTMLInputElement).files?.[0];
  if (file) stageImage(file);
  if (fileInput.value) fileInput.value.value = ""; // allow re-picking same file
}

function onPaste(e: ClipboardEvent): void {
  const item = [...(e.clipboardData?.items ?? [])].find((i) => i.type.startsWith("image/"));
  if (item) {
    const file = item.getAsFile();
    if (file) {
      e.preventDefault();
      stageImage(file);
    }
  }
}

function onDrop(e: DragEvent): void {
  dragOver.value = false;
  const file = e.dataTransfer?.files?.[0];
  if (file) stageImage(file);
}

function clearPendingImage(): void {
  if (pendingImage.value) URL.revokeObjectURL(pendingImage.value.url);
  pendingImage.value = null;
}

async function send(): Promise<void> {
  const text = draft.value;
  const image = pendingImage.value;
  if (!text.trim() && !image) return;

  draft.value = "";
  if (composer.value) composer.value.style.height = "auto";

  if (image) {
    pendingImage.value = null;
    try {
      await chat.sendImage(image.file, text);
    } catch (err) {
      uploadError.value = err instanceof Error ? err.message : "failed to send image";
    } finally {
      URL.revokeObjectURL(image.url);
    }
    return;
  }
  void chat.sendMessage(text);
}

async function logout(): Promise<void> {
  chat.teardown();
  await auth.logout();
  void router.push("/login");
}

// Right-click a DM (not applicable to groups — mute targets a person, and a
// group has no single "other member") to bring up WhatsApp-style mute options.
function openContextMenu(event: MouseEvent, c: ChatDto): void {
  if (c.isGroup) return;
  const other = c.members.find((m) => m.id !== auth.user?.id);
  if (!other) return;
  contextMenu.value = {
    x: event.clientX,
    y: event.clientY,
    userId: other.id,
    displayName: other.displayName,
  };
}

// -- rendering helpers -----------------------------------------------------------
function senderName(senderId: string): string {
  if (senderId === auth.user?.id) return "You";
  return (
    chat.activeChat?.members.find((m) => m.id === senderId)?.displayName ?? "Unknown"
  );
}

function fmtDay(iso: string): string {
  const d = new Date(iso);
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return "Today";
  if (d.toDateString() === yesterday.toDateString()) return "Yesterday";
  return d.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" });
}

type TimelineItem =
  | { kind: "divider"; key: string; label: string }
  | { kind: "message"; key: string; message: MessageDto };

const timeline = computed<TimelineItem[]>(() => {
  const items: TimelineItem[] = [];
  let lastDay = "";
  for (const m of chat.activeMessages) {
    const day = new Date(m.createdAt).toDateString();
    if (day !== lastDay) {
      lastDay = day;
      items.push({ kind: "divider", key: `d-${day}`, label: fmtDay(m.createdAt) });
    }
    items.push({ kind: "message", key: m.clientMsgId, message: m });
  }
  return items;
});

/** Last own message id — "Seen" renders when the DM partner has read it. */
const lastOwnMessageId = computed(() => {
  const last = chat.activeMessages.findLast(
    (m) => m.senderId === auth.user?.id && !m.pending,
  );
  return last?.id ?? 0;
});

const typingLabel = computed(() => {
  const names = chat.activeTypers;
  if (names.length === 0) return "";
  if (names.length === 1) return `${names[0]} is typing…`;
  return `${names.join(", ")} are typing…`;
});
</script>

<template>
  <div class="grid h-full grid-cols-[300px_1fr]">
    <aside class="flex min-h-0 min-w-0 flex-col border-r border-edge bg-panel">
      <header class="flex items-center justify-between gap-2 border-b border-edge p-3.5">
        <div class="flex min-w-0 flex-col">
          <strong class="truncate">{{ auth.user?.displayName }}</strong>
          <span v-if="!chat.connected" class="text-xs text-dim">connecting…</span>
        </div>
        <div class="flex shrink-0 gap-1.5">
          <button
            v-if="auth.user?.isAdmin"
            class="btn btn-ghost px-2.5 py-1 text-xs"
            title="Invites"
            @click="showInvites = true"
          >
            Invites
          </button>
          <button class="btn btn-ghost px-2.5 py-1 text-xs" @click="showFriends = true">
            Friends
          </button>
          <button class="btn btn-ghost px-2.5 py-1 text-xs" @click="logout">
            Sign out
          </button>
        </div>
      </header>

      <div class="flex flex-col gap-2 px-3.5 pt-3">
        <input
          v-model="searchQuery"
          class="input py-1.5 text-sm"
          placeholder="Search messages…"
        />
        <div class="grid grid-cols-2 gap-1.5">
          <button class="btn px-2 text-sm" @click="showNewChat = true">+ Chat</button>
          <button class="btn btn-ghost px-2 text-sm" @click="spaceModal = null">+ Space</button>
        </div>
      </div>

      <!-- search results replace the chat list while a query is active -->
      <nav v-if="searchQuery.trim()" class="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto p-2">
        <p v-if="searching" class="p-2 text-center text-[13px] text-dim">Searching…</p>
        <p
          v-else-if="searchResults.length === 0"
          class="p-2 text-center text-[13px] text-dim"
        >
          No matches.
        </p>
        <button
          v-for="m in searchResults"
          :key="m.id"
          class="flex cursor-pointer flex-col gap-0.5 rounded-[10px] px-3 py-2.5 text-left hover:bg-panel-2"
          @click="openResult(m)"
        >
          <span class="flex items-center justify-between gap-2">
            <span class="truncate font-semibold">{{ chat.chatNameById(m.chatId) }}</span>
            <span class="shrink-0 text-[11px] text-dim">
              {{ new Date(m.createdAt).toLocaleDateString() }}
            </span>
          </span>
          <span class="truncate text-xs text-dim">{{ m.content }}</span>
        </button>
      </nav>

      <nav v-else class="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto p-2">
        <!-- spaces with their channels -->
        <template v-for="s in chat.spaces" :key="s.id">
          <div class="mt-1 flex items-center justify-between px-2 pt-1">
            <span class="truncate text-[11px] font-bold tracking-wide text-dim uppercase">
              {{ s.name }}
            </span>
            <button
              class="shrink-0 cursor-pointer text-[11px] text-dim hover:text-ink"
              title="Manage space"
              @click="spaceModal = s"
            >
              manage
            </button>
          </div>
          <button
            v-for="c in chat.channelsOf(s.id)"
            :key="c.id"
            class="flex cursor-pointer flex-col gap-0.5 rounded-[10px] px-3 py-1.5 text-left hover:bg-panel-2"
            :class="{ 'bg-panel-2': c.id === chat.activeChatId }"
            @click="chat.openChat(c.id)"
          >
            <span class="flex items-center justify-between gap-2">
              <span class="truncate text-sm font-medium"># {{ c.title }}</span>
              <span
                v-if="c.unreadCount"
                class="shrink-0 rounded-full bg-accent px-1.5 py-px text-[11px]"
              >
                {{ c.unreadCount }}
              </span>
            </span>
          </button>
        </template>

        <!-- direct messages & standalone groups -->
        <div
          v-if="chat.spaces.length > 0 && chat.directChats.length > 0"
          class="mt-1 px-2 pt-1 text-[11px] font-bold tracking-wide text-dim uppercase"
        >
          Direct messages
        </div>
        <button
          v-for="c in chat.directChats"
          :key="c.id"
          class="flex cursor-pointer flex-col gap-0.5 rounded-[10px] px-3 py-2.5 text-left hover:bg-panel-2"
          :class="{ 'bg-panel-2': c.id === chat.activeChatId }"
          @click="chat.openChat(c.id)"
          @contextmenu.prevent="openContextMenu($event, c)"
        >
          <span class="flex items-center justify-between gap-2">
            <span class="flex min-w-0 items-center gap-1.5 font-semibold">
              <span
                v-if="chat.isOnline(c)"
                class="size-2 shrink-0 rounded-full bg-online"
              />
              <span class="truncate">{{ chat.chatName(c) }}</span>
              <span v-if="c.isEncrypted" class="shrink-0 text-[11px]" title="End-to-end encrypted">🔒</span>
              <span v-if="!c.isGroup && chat.isMutedChat(c)" class="shrink-0 text-[11px]" title="Muted">🔇</span>
            </span>
            <span
              v-if="c.unreadCount"
              class="shrink-0 rounded-full bg-accent px-1.5 py-px text-[11px]"
            >
              {{ c.unreadCount }}
            </span>
          </span>
          <span class="truncate text-xs text-dim">
            {{ c.lastMessage?.content ?? "No messages yet" }}
          </span>
        </button>
        <p
          v-if="chat.chats.length === 0 && chat.spaces.length === 0"
          class="text-center text-[13px] text-dim"
        >
          No chats yet — start one!
        </p>
      </nav>
    </aside>

    <main class="flex min-h-0 min-w-0 flex-col">
      <template v-if="chat.activeChat">
        <header class="flex items-baseline gap-2.5 border-b border-edge px-4.5 py-3.5">
          <strong>{{ chat.chatName(chat.activeChat) }}</strong>
          <span
            v-if="chat.activeChat.isEncrypted"
            class="text-xs text-online"
            title="Messages in this chat are end-to-end encrypted — the server only ever sees ciphertext."
          >
            🔒 end-to-end encrypted
          </span>
          <span v-if="chat.activeChat.isGroup" class="truncate text-xs text-dim">
            {{ chat.activeChat.members.map((m) => m.displayName).join(", ") }}
          </span>
        </header>

        <div
          ref="scroller"
          class="relative flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto p-4.5"
          :class="{ 'ring-2 ring-accent ring-inset': dragOver }"
          @dragover.prevent="dragOver = true"
          @dragleave="dragOver = false"
          @drop.prevent="onDrop"
        >
          <button
            v-if="chat.hasOlderByChat[chat.activeChat.id]"
            class="btn btn-ghost self-center px-3 py-1 text-xs"
            @click="chat.loadOlder()"
          >
            Load older messages
          </button>

          <template v-for="item in timeline" :key="item.key">
            <div v-if="item.kind === 'divider'" class="flex items-center gap-3 py-1">
              <span class="h-px flex-1 bg-edge" />
              <span class="text-[11px] text-dim">{{ item.label }}</span>
              <span class="h-px flex-1 bg-edge" />
            </div>
            <template v-else>
              <MessageItem
                :data-mid="item.message.id"
                :message="item.message"
                :own="item.message.senderId === auth.user?.id"
                :sender-name="senderName(item.message.senderId)"
                :highlighted="item.message.id === chat.highlightMessageId"
                @open="lightboxUrl = $event"
              />
              <span
                v-if="
                  !chat.activeChat.isGroup &&
                  item.message.id === lastOwnMessageId &&
                  chat.activeDmSeenUpTo >= lastOwnMessageId
                "
                class="-mt-2 self-end text-[11px] text-dim"
              >
                Seen
              </span>
            </template>
          </template>
        </div>

        <div
          v-if="chat.activeChatDetached"
          class="flex justify-center border-t border-edge bg-panel py-2"
        >
          <button class="btn px-3 py-1 text-xs" @click="chat.jumpToLatest()">
            ↓ Jump to latest messages
          </button>
        </div>

        <footer class="border-t border-edge px-4.5 pt-1.5 pb-3.5">
          <p v-if="chat.activeChatLocked" class="pb-2 text-xs text-danger">
            🔒 This chat is encrypted and can't be unlocked on this device — sign
            out and back in to restore your encryption keys.
          </p>

          <!-- staged image preview -->
          <div v-if="pendingImage" class="mb-2 flex items-center gap-2">
            <img :src="pendingImage.url" class="h-16 w-16 rounded-lg border border-edge object-cover" alt="pending" />
            <span class="text-xs text-dim">
              Image ready — add a caption (optional) and press Send.
              <span v-if="chat.activeChat.isEncrypted" class="text-online">🔒 encrypted</span>
            </span>
            <button class="btn btn-ghost ml-auto px-2 py-1 text-xs" @click="clearPendingImage">
              Remove
            </button>
          </div>
          <p v-if="uploadError" class="pb-1 text-xs text-danger">{{ uploadError }}</p>

          <p class="h-5 text-xs text-dim">{{ typingLabel }}</p>
          <div class="flex items-end gap-2.5">
            <input
              ref="fileInput"
              type="file"
              accept="image/*"
              class="hidden"
              @change="onPickFile"
            />
            <button
              class="btn btn-ghost px-3"
              title="Attach image"
              aria-label="Attach image"
              :disabled="chat.activeChatLocked"
              @click="fileInput?.click()"
            >
              📎
            </button>
            <textarea
              ref="composer"
              v-model="draft"
              class="input resize-none"
              rows="1"
              maxlength="8000"
              :disabled="chat.activeChatLocked"
              :placeholder="pendingImage ? 'Add a caption…' : 'Type a message…  (paste or drag an image)'"
              @input="onComposerInput"
              @paste="onPaste"
              @keydown.enter.exact.prevent="send"
            />
            <button
              class="btn"
              :disabled="(!draft.trim() && !pendingImage) || chat.activeChatLocked"
              @click="send"
            >
              Send
            </button>
          </div>
        </footer>
      </template>

      <div v-else class="grid flex-1 place-items-center text-dim">
        <p>Select a chat or start a new one.</p>
      </div>
    </main>

    <NewChatModal v-if="showNewChat" @close="showNewChat = false" />
    <InviteModal v-if="showInvites" @close="showInvites = false" />
    <FriendsModal v-if="showFriends" @close="showFriends = false" />
    <ChatContextMenu
      v-if="contextMenu"
      v-bind="contextMenu"
      @close="contextMenu = null"
    />
    <SpaceModal
      v-if="spaceModal !== undefined"
      :space="spaceModal"
      @close="spaceModal = undefined"
    />

    <!-- full-size image lightbox (Esc or click to dismiss) -->
    <div
      v-if="lightboxUrl"
      class="fixed inset-0 z-20 grid place-items-center bg-black/80 p-8"
      role="dialog"
      aria-modal="true"
      aria-label="Image preview"
      @click="lightboxUrl = null"
    >
      <img
        :src="lightboxUrl"
        class="max-h-full max-w-full rounded-lg object-contain"
        alt="shared image"
      />
    </div>
  </div>
</template>
