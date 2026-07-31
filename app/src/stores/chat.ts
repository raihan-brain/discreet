import { defineStore } from "pinia";
import { computed, ref, watch } from "vue";
import { api, apiBlob, apiUpload } from "../lib/api.js";
import { ChatSocket } from "../lib/ws.js";
import {
  decryptBytes,
  decryptText,
  encryptBytes,
  encryptText,
  unwrapChatKey,
} from "../lib/crypto.js";
import {
  CONTENT_TYPES as CT,
  isAttachmentType,
  isEncryptedType,
  previewText,
} from "../lib/contentTypes.js";
import { prepareImage } from "../lib/images.js";
import { setUnreadBadge } from "../lib/badge.js";
import { getLocalPrivateKeyJwk } from "../lib/e2ee.js";
import type {
  AttachmentDescriptor,
  ChatDto,
  LastMessageDto,
  MessageDto,
  ServerEvent,
  SpaceDto,
} from "../types.js";
import { useAuthStore } from "./auth.js";
import { useFriendsStore } from "./friends.js";

const LOCKED_PLACEHOLDER = "🔒 Encrypted message (unable to decrypt on this device)";

// Re-exported for existing importers; the implementation now lives in the pure
// contentTypes module so it can be unit-tested without the store's deps.
export { previewText };

const PAGE_SIZE = 50;
const TYPING_TTL_MS = 3500;
const TYPING_THROTTLE_MS = 2000;

export const useChatStore = defineStore("chat", () => {
  const auth = useAuthStore();
  const friends = useFriendsStore();

  const chats = ref<ChatDto[]>([]);
  const spaces = ref<SpaceDto[]>([]);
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

  /**
   * Decrypt an inbound message's content in place (no-op for plaintext). Works
   * for both encrypted text and encrypted attachment descriptors — after this,
   * `content` holds plaintext (text) or descriptor JSON (attachment).
   */
  async function decryptInbound(
    message: MessageDto,
    chat?: ChatDto,
  ): Promise<MessageDto> {
    if (!isEncryptedType(message.contentType)) return message;
    const target = chat ?? chats.value.find((c) => c.id === message.chatId);
    const key = target ? await chatKeyFor(target) : null;
    if (!key) {
      if (!isAttachmentType(message.contentType)) message.content = LOCKED_PLACEHOLDER;
      return message; // attachment: leave content, rendering shows a locked tile
    }
    try {
      message.content = await decryptText(key, message.content);
    } catch {
      if (!isAttachmentType(message.contentType)) message.content = LOCKED_PLACEHOLDER;
    }
    return message;
  }

  async function decryptList(messages: MessageDto[], chatId: string): Promise<MessageDto[]> {
    const chat = chats.value.find((c) => c.id === chatId);
    await Promise.all(messages.map((m) => decryptInbound(m, chat)));
    return messages;
  }

  // --- attachments ---------------------------------------------------------
  // Object URLs are cached per attachment id so re-renders don't refetch, and
  // revoked on teardown.
  const attachmentUrlCache = new Map<string, Promise<string | null>>();
  const localPreviewUrls = new Set<string>(); // sender-side optimistic previews

  /** Parsed image descriptor for an attachment message, or null. */
  function descriptorFor(message: MessageDto): AttachmentDescriptor | null {
    if (!isAttachmentType(message.contentType)) return null;
    try {
      return JSON.parse(message.content) as AttachmentDescriptor;
    } catch {
      return null; // still-encrypted (locked device) or malformed
    }
  }

  /**
   * Resolve a displayable object URL for a message's image: download the blob,
   * decrypt it if the chat is encrypted, and cache the result.
   */
  function attachmentUrl(message: MessageDto): Promise<string | null> {
    if (message.localPreviewUrl) return Promise.resolve(message.localPreviewUrl);
    const id = message.attachmentId;
    const descriptor = descriptorFor(message);
    if (!id || !descriptor) return Promise.resolve(null);

    let cached = attachmentUrlCache.get(id);
    if (!cached) {
      cached = (async () => {
        try {
          const blob = await apiBlob(`/attachments/${id}`);
          const chat = chats.value.find((c) => c.id === message.chatId);
          let bytes = await blob.arrayBuffer();
          if (chat?.isEncrypted) {
            const key = await chatKeyFor(chat);
            if (!key) return null;
            bytes = await decryptBytes(key, bytes);
          }
          return URL.createObjectURL(new Blob([bytes], { type: descriptor.mime }));
        } catch {
          return null;
        }
      })();
      attachmentUrlCache.set(id, cached);
    }
    return cached;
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
    setUnreadBadge(n);
  });

  function chatName(chat: ChatDto): string {
    if (chat.spaceId) return `# ${chat.title ?? "channel"}`;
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

  function isMutedChat(chat: ChatDto): boolean {
    if (chat.isGroup) return false;
    const other = chat.members.find((m) => m.id !== auth.user?.id);
    return other !== undefined && friends.isMuted(other.id);
  }

  async function loadChats(): Promise<void> {
    const res = await api<{ chats: ChatDto[] }>("GET", "/chats");
    // Sidebar previews of encrypted chats arrive as ciphertext — decrypt them.
    // Image messages render as "📷 Photo" (never their descriptor JSON).
    await Promise.all(
      res.chats.map(async (c) => {
        const lm = c.lastMessage;
        if (!lm) return;
        if (isAttachmentType(lm.contentType)) {
          lm.content = "📷 Photo";
        } else if (c.isEncrypted) {
          const key = await chatKeyFor(c);
          lm.content = key
            ? await decryptText(key, lm.content).catch(() => "🔒")
            : "🔒 Encrypted message";
        }
      }),
    );
    chats.value = res.chats;
  }

  // --- spaces ----------------------------------------------------------------
  async function loadSpaces(): Promise<void> {
    const res = await api<{ spaces: SpaceDto[] }>("GET", "/spaces");
    spaces.value = res.spaces;
  }

  /** Chats that live inside a given space (its channels). */
  function channelsOf(spaceId: string): ChatDto[] {
    return chats.value.filter((c) => c.spaceId === spaceId);
  }

  /** DMs and standalone groups (everything not inside a space). */
  const directChats = computed(() => chats.value.filter((c) => c.spaceId === null));

  async function createSpace(name: string): Promise<void> {
    const res = await api<{ space: SpaceDto; chat: ChatDto }>("POST", "/spaces", { name });
    await Promise.all([loadSpaces(), loadChats()]);
    await openChat(res.chat.id);
  }

  async function createChannel(spaceId: string, name: string): Promise<void> {
    const res = await api<{ chat: ChatDto }>(`POST`, `/spaces/${spaceId}/channels`, { name });
    await loadChats();
    await openChat(res.chat.id);
  }

  async function deleteChannel(spaceId: string, chatId: string): Promise<void> {
    await api("DELETE", `/spaces/${spaceId}/channels/${chatId}`);
    removeChatLocally(chatId);
  }

  async function addSpaceMember(spaceId: string, userId: string): Promise<void> {
    await api("POST", `/spaces/${spaceId}/members`, { userId });
    await loadSpaces();
  }

  async function removeSpaceMember(spaceId: string, userId: string): Promise<void> {
    await api("DELETE", `/spaces/${spaceId}/members/${userId}`);
    await Promise.all([loadSpaces(), loadChats()]);
  }

  async function setSpaceRole(
    spaceId: string,
    userId: string,
    role: "admin" | "member",
  ): Promise<void> {
    await api("PATCH", `/spaces/${spaceId}/members/${userId}`, { role });
    await loadSpaces();
  }

  async function renameSpace(spaceId: string, name: string): Promise<void> {
    await api("PATCH", `/spaces/${spaceId}`, { name });
    await loadSpaces();
  }

  async function deleteSpace(spaceId: string): Promise<void> {
    await api("DELETE", `/spaces/${spaceId}`);
    await Promise.all([loadSpaces(), loadChats()]);
    pruneMissingActive();
  }

  function removeChatLocally(chatId: string): void {
    chats.value = chats.value.filter((c) => c.id !== chatId);
    delete messagesByChat.value[chatId];
    if (activeChatId.value === chatId) activeChatId.value = null;
  }

  function pruneMissingActive(): void {
    if (activeChatId.value && !chats.value.some((c) => c.id === activeChatId.value)) {
      activeChatId.value = null;
    }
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

  function makeOptimistic(
    chatId: string,
    content: string,
    contentType: string,
    extra?: Partial<MessageDto>,
  ): MessageDto {
    return {
      id: Number.MAX_SAFE_INTEGER, // sorts last; replaced by the ack
      chatId,
      senderId: auth.user!.id,
      clientMsgId: crypto.randomUUID(),
      content,
      contentType,
      createdAt: new Date().toISOString(),
      editedAt: null,
      attachmentId: null,
      pending: true,
      ...extra,
    };
  }

  /** Send an already-pushed optimistic message over WS, falling back to REST. */
  async function dispatchMessage(
    chatId: string,
    optimistic: MessageDto,
    wireContent: string,
    contentType: string,
    attachmentId?: string,
  ): Promise<void> {
    const sentViaWs = socket?.send({
      type: "message.send",
      chatId,
      clientMsgId: optimistic.clientMsgId,
      content: wireContent,
      contentType,
      attachmentId,
    });
    if (!sentViaWs) {
      try {
        const res = await api<{ message: MessageDto }>(
          "POST",
          `/chats/${chatId}/messages`,
          { clientMsgId: optimistic.clientMsgId, content: wireContent, contentType, attachmentId },
        );
        resolvePending(await decryptInbound(res.message));
      } catch {
        // leave it pending; reconnect sync will reconcile or the user retries
      }
    }
  }

  async function sendMessage(content: string): Promise<void> {
    const chatId = activeChatId.value;
    const chat = activeChat.value;
    if (!chatId || !chat || !content.trim()) return;
    const plaintext = content.trim();

    // Encrypted chat: ciphertext on the wire, plaintext in the local UI.
    let wireContent = plaintext;
    let contentType: string = CT.text;
    if (chat.isEncrypted) {
      const key = await chatKeyFor(chat);
      if (!key) return; // locked on this device — composer is disabled anyway
      wireContent = await encryptText(key, plaintext);
      contentType = CT.e2eeText;
    }

    const optimistic = makeOptimistic(chatId, plaintext, contentType);
    (messagesByChat.value[chatId] ??= []).push(optimistic);
    await dispatchMessage(chatId, optimistic, wireContent, contentType);
  }

  /**
   * Attach and send an image. Bytes are downscaled to fit the size limit, then
   * (for encrypted chats) encrypted with the chat key before upload — the
   * server only ever stores ciphertext. The descriptor (mime/size/caption) is
   * carried as the message content, itself encrypted in encrypted chats.
   */
  async function sendImage(file: File, caption?: string): Promise<void> {
    const chatId = activeChatId.value;
    const chat = activeChat.value;
    if (!chatId || !chat) return;

    const encrypted = chat.isEncrypted;
    const key = encrypted ? await chatKeyFor(chat) : null;
    if (encrypted && !key) return; // locked device

    const img = await prepareImage(file);
    const descriptor: AttachmentDescriptor = {
      mime: img.mime,
      width: img.width,
      height: img.height,
      name: img.name,
      ...(caption?.trim() ? { caption: caption.trim() } : {}),
    };
    const descriptorJson = JSON.stringify(descriptor);
    const contentType = encrypted ? CT.e2eeAttach : CT.attach;

    // Show a local preview immediately (before upload finishes).
    const localUrl = URL.createObjectURL(new Blob([img.bytes], { type: img.mime }));
    localPreviewUrls.add(localUrl);
    const optimistic = makeOptimistic(chatId, descriptorJson, contentType, {
      localPreviewUrl: localUrl,
    });
    (messagesByChat.value[chatId] ??= []).push(optimistic);

    try {
      const uploadBytes = encrypted ? await encryptBytes(key!, img.bytes) : img.bytes;
      const uploadMime = encrypted ? "application/octet-stream" : img.mime;
      const up = await apiUpload<{ id: string }>(
        `/chats/${chatId}/attachments?mime=${encodeURIComponent(uploadMime)}&encrypted=${encrypted ? 1 : 0}`,
        uploadBytes,
      );
      // Seed the cache so the acked (server) message renders without a refetch.
      attachmentUrlCache.set(up.id, Promise.resolve(localUrl));
      optimistic.attachmentId = up.id;

      const wireContent = encrypted ? await encryptText(key!, descriptorJson) : descriptorJson;
      await dispatchMessage(chatId, optimistic, wireContent, contentType, up.id);
    } catch (err) {
      // Upload/send failed — drop the optimistic message and free the preview.
      const list = messagesByChat.value[chatId];
      const idx = list?.findIndex((m) => m.clientMsgId === optimistic.clientMsgId) ?? -1;
      if (list && idx !== -1) list.splice(idx, 1);
      URL.revokeObjectURL(localUrl);
      localPreviewUrls.delete(localUrl);
      throw err;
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
      if (lastMessage) lastMessage.content = previewText(lastMessage.contentType, lastMessage.content);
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
      content: previewText(message.contentType, message.content),
      contentType: message.contentType,
      createdAt: message.createdAt,
    };
    // Only auto-mark-read if the active chat is actually being looked at —
    // an "active" chat behind a minimized/unfocused window is still unread.
    const isActiveAndVisible =
      message.chatId === activeChatId.value &&
      !activeChatDetached.value &&
      document.visibilityState === "visible" &&
      document.hasFocus();
    if (isActiveAndVisible) {
      markActiveChatRead();
    } else if (message.senderId !== auth.user?.id) {
      chat.unreadCount += 1;
    }
    // float the chat to the top
    chats.value = [chat, ...chats.value.filter((c) => c.id !== chat.id)];
  }

  function maybeNotify(message: MessageDto): void {
    if (message.senderId === auth.user?.id) return;
    if (friends.isMuted(message.senderId)) return;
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
    const body = previewText(message.contentType, message.content).slice(0, 140);
    try {
      new Notification(title, { body, silent: false });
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
      case "friend.added":
        friends.applyFriendAdded(event.userId);
        break;
      case "friend.removed":
        friends.applyFriendRemoved(event.userId);
        break;
      case "mute.updated":
        friends.applyMuteUpdated(event);
        break;
      case "mute.removed":
        friends.applyMuteRemoved(event.userId);
        break;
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
      case "chat.deleted":
        removeChatLocally(event.chatId);
        break;
      case "space.updated":
        // Membership/role/structure changed — resync (cheap at this scale).
        await Promise.all([loadSpaces(), loadChats()]);
        pruneMissingActive();
        break;
      case "space.removed":
        await Promise.all([loadSpaces(), loadChats()]);
        pruneMissingActive();
        break;
      case "pong":
      case "error":
        break;
    }
  }

  /** After a reconnect: refresh the chat list and backfill the open chat. */
  async function resync(): Promise<void> {
    await Promise.all([loadChats(), loadSpaces()]);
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

  // Catches up the active chat's read state (and thus the badge/title) once
  // the window is actually looked at again after being minimized/unfocused.
  function onWindowFocused(): void {
    if (document.visibilityState === "visible" && document.hasFocus()) {
      markActiveChatRead();
    }
  }

  async function init(): Promise<void> {
    await Promise.all([loadChats(), loadSpaces(), friends.loadFriends(), friends.loadMutes()]);
    socket = new ChatSocket(handleEvent, () => void resync());
    void socket.connect();
    if (typeof Notification !== "undefined" && Notification.permission === "default") {
      void Notification.requestPermission();
    }
    window.addEventListener("focus", onWindowFocused);
    document.addEventListener("visibilitychange", onWindowFocused);
  }

  function teardown(): void {
    window.removeEventListener("focus", onWindowFocused);
    document.removeEventListener("visibilitychange", onWindowFocused);
    socket?.close();
    socket = null;
    connected.value = false;
    chatKeyCache.clear();
    // Free image object URLs (both downloaded and local previews).
    for (const p of attachmentUrlCache.values()) {
      void p.then((url) => url && URL.revokeObjectURL(url)).catch(() => {});
    }
    for (const url of localPreviewUrls) URL.revokeObjectURL(url);
    attachmentUrlCache.clear();
    localPreviewUrls.clear();
    chats.value = [];
    spaces.value = [];
    messagesByChat.value = {};
    hasOlderByChat.value = {};
    detachedChats.value = new Set();
    typingByChat.value = {};
    activeChatId.value = null;
    highlightMessageId.value = null;
    onlineUserIds.value = new Set();
    document.title = "Chat";
    setUnreadBadge(0);
  }

  return {
    chats,
    spaces,
    directChats,
    channelsOf,
    loadSpaces,
    createSpace,
    createChannel,
    deleteChannel,
    addSpaceMember,
    removeSpaceMember,
    setSpaceRole,
    renameSpace,
    deleteSpace,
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
    isMutedChat,
    loadChats,
    openChat,
    openChatAt,
    jumpToLatest,
    loadOlder,
    sendMessage,
    sendImage,
    sendTyping,
    editMessage,
    deleteMessage,
    searchMessages,
    descriptorFor,
    attachmentUrl,
    isAttachmentMessage: (m: MessageDto) => isAttachmentType(m.contentType),
    markActiveChatRead,
    init,
    teardown,
  };
});
