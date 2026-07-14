import { defineStore } from "pinia";
import { computed, ref, watch } from "vue";
import { api } from "../lib/api.js";
import { ChatSocket } from "../lib/ws.js";
import { decryptText, E2EE_CONTENT_TYPE, encryptText, unwrapChatKey } from "../lib/crypto.js";
import { getLocalPrivateKeyJwk } from "../lib/e2ee.js";
import type { ChatDto, LastMessageDto, MessageDto, ServerEvent } from "../types.js";
import { useAuthStore } from "./auth.js";

const LOCKED_PLACEHOLDER = "🔒 Encrypted message (unable to decrypt on this device)";

const PAGE_SIZE = 50;
const TYPING_TTL_MS = 3500;
const TYPING_THROTTLE_MS = 2000;

export const useChatStore = defineStore("chat", () => {
  const auth = useAuthStore();

  const chats = ref<ChatDto[]>([]);
  const messagesByChat = ref<Record<string, MessageDto[]>>({});
  const hasOlderByChat = ref<Record<string, boolean>>({});
  // Chats whose loaded window is centered on a search hit, not the newest
  // message — live appends are suppressed until the user jumps to latest.
  const detachedChats = ref<Set<string>>(new Set());
  const activeChatId = ref<string | null>(null);
  const onlineUserIds = ref<Set<string>>(new Set());
  const typingByChat = ref<Record<string, Record<string, number>>>({});
  const highlightMessageId = ref<number | null>(null);
  const connected = ref(false);
  let socket: ChatSocket | null = null;
  const lastTypingSentAt: Record<string, number> = {};
  const chatKeyCache = new Map<string, Promise<CryptoKey | null>>();

  /** Unwrap (and cache) the AES key for an encrypted chat; null if locked. */
  function chatKeyFor(chat: ChatDto): Promise<CryptoKey | null> {
    if (!chat.isEncrypted || !chat.encryptedKey) return Promise.resolve(null);
    let cached = chatKeyCache.get(chat.id);
    if (!cached) {
      const priv = getLocalPrivateKeyJwk();
      cached = priv
        ? unwrapChatKey(chat.encryptedKey, priv).catch(() => null)
        : Promise.resolve(null);
      chatKeyCache.set(chat.id, cached);
    }
    return cached;
  }

  /** Decrypt an inbound message in place (no-op for plaintext messages). */
  async function decryptInbound(
    message: MessageDto,
    chat?: ChatDto,
  ): Promise<MessageDto> {
    if (message.contentType !== E2EE_CONTENT_TYPE) return message;
    const target = chat ?? chats.value.find((c) => c.id === message.chatId);
    const key = target ? await chatKeyFor(target) : null;
    if (!key) {
      message.content = LOCKED_PLACEHOLDER;
      return message;
    }
    try {
      message.content = await decryptText(key, message.content);
    } catch {
      message.content = LOCKED_PLACEHOLDER;
    }
    return message;
  }

  async function decryptList(messages: MessageDto[], chatId: string): Promise<MessageDto[]> {
    const chat = chats.value.find((c) => c.id === chatId);
    await Promise.all(messages.map((m) => decryptInbound(m, chat)));
    return messages;
  }

  const activeChat = computed(
    () => chats.value.find((c) => c.id === activeChatId.value) ?? null,
  );
  const activeMessages = computed(() =>
    activeChatId.value ? (messagesByChat.value[activeChatId.value] ?? []) : [],
  );
  const activeChatDetached = computed(
    () => activeChatId.value !== null && detachedChats.value.has(activeChatId.value),
  );

  /** Display names of people currently typing in the active chat. */
  const activeTypers = computed(() => {
    const chat = activeChat.value;
    if (!chat) return [];
    const now = Date.now();
    const perUser = typingByChat.value[chat.id] ?? {};
    return chat.members
      .filter((m) => m.id !== auth.user?.id && (perUser[m.id] ?? 0) > now)
      .map((m) => m.displayName);
  });

  /** For DMs: id of the last own message the other member has read. */
  const activeDmSeenUpTo = computed(() => {
    const chat = activeChat.value;
    if (!chat || chat.isGroup) return 0;
    const other = chat.members.find((m) => m.id !== auth.user?.id);
    return other ? (chat.memberReads[other.id] ?? 0) : 0;
  });

  const totalUnread = computed(() =>
    chats.value.reduce((n, c) => n + c.unreadCount, 0),
  );
  watch(totalUnread, (n) => {
    document.title = n > 0 ? `(${n}) Chat` : "Chat";
  });

  function chatName(chat: ChatDto): string {
    if (chat.isGroup) return chat.title ?? "Group";
    const other = chat.members.find((m) => m.id !== auth.user?.id);
    return other?.displayName ?? "DM";
  }

  function chatNameById(chatId: string): string {
    const chat = chats.value.find((c) => c.id === chatId);
    return chat ? chatName(chat) : "Chat";
  }

  function isOnline(chat: ChatDto): boolean {
    if (chat.isGroup) return false;
    const other = chat.members.find((m) => m.id !== auth.user?.id);
    return other !== undefined && onlineUserIds.value.has(other.id);
  }

  async function loadChats(): Promise<void> {
    const res = await api<{ chats: ChatDto[] }>("GET", "/chats");
    // Sidebar previews of encrypted chats arrive as ciphertext — decrypt them.
    await Promise.all(
      res.chats.map(async (c) => {
        if (!c.isEncrypted || !c.lastMessage) return;
        const key = await chatKeyFor(c);
        c.lastMessage.content = key
          ? await decryptText(key, c.lastMessage.content).catch(() => "🔒")
          : "🔒 Encrypted message";
      }),
    );
    chats.value = res.chats;
  }

  async function fetchLatest(chatId: string): Promise<void> {
    const res = await api<{ messages: MessageDto[] }>(
      "GET",
      `/chats/${chatId}/messages?limit=${PAGE_SIZE}`,
    );
    messagesByChat.value[chatId] = await decryptList(res.messages, chatId);
    hasOlderByChat.value[chatId] = res.messages.length === PAGE_SIZE;
    detachedChats.value.delete(chatId);
    detachedChats.value = new Set(detachedChats.value);
  }

  /** True when the active chat is encrypted but this device can't unlock it. */
  const activeChatLocked = ref(false);

  async function refreshLockState(chatId: string): Promise<void> {
    const chat = chats.value.find((c) => c.id === chatId);
    activeChatLocked.value =
      chat?.isEncrypted === true && (await chatKeyFor(chat)) === null;
  }

  async function openChat(chatId: string): Promise<void> {
    activeChatId.value = chatId;
    await refreshLockState(chatId);
    if (!messagesByChat.value[chatId] || detachedChats.value.has(chatId)) {
      await fetchLatest(chatId);
    }
    markActiveChatRead();
  }

  /** Jump to a specific message (search result): load a window around it. */
  async function openChatAt(chatId: string, messageId: number): Promise<void> {
    activeChatId.value = chatId;
    await refreshLockState(chatId);
    const res = await api<{ messages: MessageDto[] }>(
      "GET",
      `/chats/${chatId}/messages?around=${messageId}&limit=${PAGE_SIZE}`,
    );
    messagesByChat.value[chatId] = await decryptList(res.messages, chatId);
    hasOlderByChat.value[chatId] = true;
    const newest = res.messages[res.messages.length - 1];
    const chat = chats.value.find((c) => c.id === chatId);
    const atLatest =
      !chat?.lastMessage || (newest !== undefined && newest.id >= chat.lastMessage.id);
    if (atLatest) detachedChats.value.delete(chatId);
    else detachedChats.value.add(chatId);
    detachedChats.value = new Set(detachedChats.value);

    highlightMessageId.value = messageId;
    setTimeout(() => {
      if (highlightMessageId.value === messageId) highlightMessageId.value = null;
    }, 2500);
  }

  async function jumpToLatest(): Promise<void> {
    if (!activeChatId.value) return;
    await fetchLatest(activeChatId.value);
    markActiveChatRead();
  }

  async function loadOlder(): Promise<void> {
    const chatId = activeChatId.value;
    if (!chatId) return;
    const existing = messagesByChat.value[chatId] ?? [];
    const oldest = existing.find((m) => !m.pending);
    if (!oldest) return;
    const res = await api<{ messages: MessageDto[] }>(
      "GET",
      `/chats/${chatId}/messages?before=${oldest.id}&limit=${PAGE_SIZE}`,
    );
    await decryptList(res.messages, chatId);
    messagesByChat.value[chatId] = [...res.messages, ...existing];
    hasOlderByChat.value[chatId] = res.messages.length === PAGE_SIZE;
  }

  function markActiveChatRead(): void {
    const chat = activeChat.value;
    if (activeChatDetached.value) return; // window isn't at the newest message
    const last = activeMessages.value.findLast((m) => !m.pending);
    if (!chat || !last || last.id <= chat.lastReadMessageId) return;
    chat.lastReadMessageId = last.id;
    chat.unreadCount = 0;
    if (!socket?.send({ type: "read", chatId: chat.id, lastReadMessageId: last.id })) {
      void api("POST", `/chats/${chat.id}/read`, { lastReadMessageId: last.id }).catch(
        () => {},
      );
    }
  }

  /** Called from the composer while the user types; throttled per chat. */
  function sendTyping(): void {
    const chatId = activeChatId.value;
    if (!chatId) return;
    const now = Date.now();
    if (now - (lastTypingSentAt[chatId] ?? 0) < TYPING_THROTTLE_MS) return;
    if (socket?.send({ type: "typing", chatId })) lastTypingSentAt[chatId] = now;
  }

  async function sendMessage(content: string): Promise<void> {
    const chatId = activeChatId.value;
    const chat = activeChat.value;
    if (!chatId || !chat || !content.trim()) return;
    const plaintext = content.trim();

    // Encrypted chat: ciphertext on the wire, plaintext in the local UI.
    let wireContent = plaintext;
    let contentType = "text/plain";
    if (chat.isEncrypted) {
      const key = await chatKeyFor(chat);
      if (!key) return; // locked on this device — composer is disabled anyway
      wireContent = await encryptText(key, plaintext);
      contentType = E2EE_CONTENT_TYPE;
    }

    const clientMsgId = crypto.randomUUID();
    const optimistic: MessageDto = {
      id: Number.MAX_SAFE_INTEGER, // sorts last; replaced by the ack
      chatId,
      senderId: auth.user!.id,
      clientMsgId,
      content: plaintext,
      contentType,
      createdAt: new Date().toISOString(),
      editedAt: null,
      pending: true,
    };
    (messagesByChat.value[chatId] ??= []).push(optimistic);

    const sentViaWs = socket?.send({
      type: "message.send",
      chatId,
      clientMsgId,
      content: wireContent,
      contentType,
    });
    if (!sentViaWs) {
      try {
        const res = await api<{ message: MessageDto }>(
          "POST",
          `/chats/${chatId}/messages`,
          { clientMsgId, content: wireContent, contentType },
        );
        resolvePending(await decryptInbound(res.message));
      } catch {
        // leave it pending; reconnect sync will reconcile or the user retries
      }
    }
  }

  async function editMessage(message: MessageDto, content: string): Promise<void> {
    const chat = chats.value.find((c) => c.id === message.chatId);
    let wireContent = content;
    if (chat?.isEncrypted) {
      const key = await chatKeyFor(chat);
      if (!key) return;
      wireContent = await encryptText(key, content);
    }
    const res = await api<{ message: MessageDto }>(
      "PATCH",
      `/chats/${message.chatId}/messages/${message.id}`,
      { content: wireContent },
    );
    // WS broadcast also arrives; both paths decrypt and both are idempotent.
    applyUpdated(await decryptInbound(res.message));
  }

  async function deleteMessage(message: MessageDto): Promise<void> {
    const res = await api<{
      messageId: number;
      lastMessage: LastMessageDto | null;
    }>("DELETE", `/chats/${message.chatId}/messages/${message.id}`);
    applyDeleted(message.chatId, res.messageId, res.lastMessage);
  }

  async function searchMessages(q: string): Promise<MessageDto[]> {
    const res = await api<{ messages: MessageDto[] }>(
      "GET",
      `/search?q=${encodeURIComponent(q)}`,
    );
    return res.messages;
  }

  /** Replace the optimistic copy with the canonical stored message. */
  function resolvePending(message: MessageDto): boolean {
    const list = messagesByChat.value[message.chatId];
    if (!list) return false;
    const idx = list.findIndex(
      (m) => m.pending && m.clientMsgId === message.clientMsgId,
    );
    if (idx === -1) return list.some((m) => m.id === message.id);
    list[idx] = message;
    return true;
  }

  function applyUpdated(message: MessageDto): void {
    const list = messagesByChat.value[message.chatId];
    const idx = list?.findIndex((m) => m.id === message.id) ?? -1;
    if (list && idx !== -1) list[idx] = message;
    const chat = chats.value.find((c) => c.id === message.chatId);
    if (chat?.lastMessage && chat.lastMessage.id === message.id) {
      chat.lastMessage.content = message.content;
    }
  }

  /** Hard delete: drop the message locally and refresh the sidebar preview. */
  function applyDeleted(
    chatId: string,
    messageId: number,
    lastMessage: LastMessageDto | null,
  ): void {
    const list = messagesByChat.value[chatId];
    if (list) {
      const idx = list.findIndex((m) => m.id === messageId);
      if (idx !== -1) list.splice(idx, 1);
    }
    const chat = chats.value.find((c) => c.id === chatId);
    if (!chat) return;
    if (!chat.lastMessage || chat.lastMessage.id <= messageId || lastMessage === null) {
      chat.lastMessage = lastMessage;
    }
    // Best-effort unread correction if the deleted message hadn't been read.
    if (messageId > chat.lastReadMessageId && chat.unreadCount > 0) {
      chat.unreadCount -= 1;
    }
  }

  function updateChatPreview(message: MessageDto): void {
    const chat = chats.value.find((c) => c.id === message.chatId);
    if (!chat) {
      void loadChats(); // message for a chat we don't know yet — resync
      return;
    }
    chat.lastMessage = {
      id: message.id,
      senderId: message.senderId,
      content: message.content,
      createdAt: message.createdAt,
    };
    if (message.chatId === activeChatId.value && !activeChatDetached.value) {
      markActiveChatRead();
    } else if (message.senderId !== auth.user?.id) {
      chat.unreadCount += 1;
    }
    // float the chat to the top
    chats.value = [chat, ...chats.value.filter((c) => c.id !== chat.id)];
  }

  function maybeNotify(message: MessageDto): void {
    if (message.senderId === auth.user?.id) return;
    if (typeof Notification === "undefined" || Notification.permission !== "granted")
      return;
    const inView =
      message.chatId === activeChatId.value &&
      document.visibilityState === "visible" &&
      document.hasFocus();
    if (inView) return;
    const chat = chats.value.find((c) => c.id === message.chatId);
    const sender =
      chat?.members.find((m) => m.id === message.senderId)?.displayName ?? "Someone";
    const title = chat?.isGroup ? `${sender} · ${chat.title ?? "Group"}` : sender;
    try {
      new Notification(title, { body: message.content.slice(0, 140), silent: false });
    } catch {
      // notification constructor can throw on some platforms — never fatal
    }
  }

  function clearTyping(chatId: string, userId: string): void {
    const perUser = typingByChat.value[chatId];
    if (perUser) delete perUser[userId];
    typingByChat.value = { ...typingByChat.value };
  }

  // Message events involve async decryption; a serial queue preserves order.
  let eventQueue: Promise<void> = Promise.resolve();
  function handleEvent(event: ServerEvent): void {
    eventQueue = eventQueue
      .then(() => handleEventAsync(event))
      .catch((err) => console.error("event handling failed", err));
  }

  async function handleEventAsync(event: ServerEvent): Promise<void> {
    switch (event.type) {
      case "ready":
        connected.value = true;
        onlineUserIds.value = new Set(event.onlineUserIds);
        break;
      case "presence": {
        const next = new Set(onlineUserIds.value);
        if (event.online) next.add(event.userId);
        else next.delete(event.userId);
        onlineUserIds.value = next;
        break;
      }
      case "message.ack":
        await decryptInbound(event.message);
        resolvePending(event.message);
        updateChatPreview(event.message);
        break;
      case "message.new": {
        clearTyping(event.message.chatId, event.message.senderId);
        await decryptInbound(event.message);
        if (resolvePending(event.message)) {
          updateChatPreview(event.message);
          break;
        }
        const list = messagesByChat.value[event.message.chatId];
        const detached = detachedChats.value.has(event.message.chatId);
        if (list && !detached && !list.some((m) => m.id === event.message.id)) {
          list.push(event.message);
        }
        updateChatPreview(event.message);
        maybeNotify(event.message);
        break;
      }
      case "message.updated":
        applyUpdated(await decryptInbound(event.message));
        break;
      case "message.deleted": {
        const chat = chats.value.find((c) => c.id === event.chatId);
        if (event.lastMessage && chat?.isEncrypted) {
          const key = await chatKeyFor(chat);
          event.lastMessage.content = key
            ? await decryptText(key, event.lastMessage.content).catch(() => "🔒")
            : "🔒 Encrypted message";
        }
        applyDeleted(event.chatId, event.messageId, event.lastMessage);
        break;
      }
      case "typing": {
        const perUser = { ...(typingByChat.value[event.chatId] ?? {}) };
        perUser[event.userId] = Date.now() + TYPING_TTL_MS;
        typingByChat.value = { ...typingByChat.value, [event.chatId]: perUser };
        setTimeout(() => {
          const entry = typingByChat.value[event.chatId]?.[event.userId];
          if (entry !== undefined && entry <= Date.now()) {
            clearTyping(event.chatId, event.userId);
          }
        }, TYPING_TTL_MS + 100);
        break;
      }
      case "read": {
        const chat = chats.value.find((c) => c.id === event.chatId);
        if (chat) {
          chat.memberReads = {
            ...chat.memberReads,
            [event.userId]: event.lastReadMessageId,
          };
        }
        break;
      }
      case "chat.created":
        if (!chats.value.some((c) => c.id === event.chat.id)) {
          chats.value = [event.chat, ...chats.value];
        }
        break;
      case "pong":
      case "error":
        break;
    }
  }

  /** After a reconnect: refresh the chat list and backfill the open chat. */
  async function resync(): Promise<void> {
    await loadChats();
    const chatId = activeChatId.value;
    const list = chatId ? messagesByChat.value[chatId] : undefined;
    if (!chatId || !list || detachedChats.value.has(chatId)) return;
    const newest = list.findLast((m) => !m.pending);
    const res = await api<{ messages: MessageDto[] }>(
      "GET",
      `/chats/${chatId}/messages?since=${newest?.id ?? 0}&limit=200`,
    );
    await decryptList(res.messages, chatId);
    for (const message of res.messages) {
      if (!resolvePending(message) && !list.some((m) => m.id === message.id)) {
        // insert before any pending tail
        const firstPending = list.findIndex((m) => m.pending);
        if (firstPending === -1) list.push(message);
        else list.splice(firstPending, 0, message);
      }
    }
  }

  async function init(): Promise<void> {
    await loadChats();
    socket = new ChatSocket(handleEvent, () => void resync());
    void socket.connect();
    if (typeof Notification !== "undefined" && Notification.permission === "default") {
      void Notification.requestPermission();
    }
  }

  function teardown(): void {
    socket?.close();
    socket = null;
    connected.value = false;
    chatKeyCache.clear();
    chats.value = [];
    messagesByChat.value = {};
    hasOlderByChat.value = {};
    detachedChats.value = new Set();
    typingByChat.value = {};
    activeChatId.value = null;
    highlightMessageId.value = null;
    onlineUserIds.value = new Set();
    document.title = "Chat";
  }

  return {
    chats,
    activeChatId,
    activeChat,
    activeMessages,
    activeChatDetached,
    activeChatLocked,
    activeTypers,
    activeDmSeenUpTo,
    hasOlderByChat,
    highlightMessageId,
    onlineUserIds,
    connected,
    chatName,
    chatNameById,
    isOnline,
    loadChats,
    openChat,
    openChatAt,
    jumpToLatest,
    loadOlder,
    sendMessage,
    sendTyping,
    editMessage,
    deleteMessage,
    searchMessages,
    markActiveChatRead,
    init,
    teardown,
  };
});
