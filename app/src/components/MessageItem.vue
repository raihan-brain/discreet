<script setup lang="ts">
import { computed, nextTick, ref } from "vue";
import { useChatStore } from "../stores/chat.js";
import type { MessageDto } from "../types.js";

const props = defineProps<{
  message: MessageDto;
  own: boolean;
  senderName: string;
  highlighted: boolean;
}>();

const chat = useChatStore();
const editing = ref(false);
const draft = ref("");
const editBox = ref<HTMLTextAreaElement | null>(null);
const busy = ref(false);

// Render http(s) links as anchors without ever using v-html.
const parts = computed(() => {
  const out: Array<{ text: string; url?: string }> = [];
  const re = /https?:\/\/[^\s<>"']+/g;
  let last = 0;
  for (const m of props.message.content.matchAll(re)) {
    if (m.index > last) out.push({ text: props.message.content.slice(last, m.index) });
    out.push({ text: m[0], url: m[0] });
    last = m.index + m[0].length;
  }
  if (last < props.message.content.length) {
    out.push({ text: props.message.content.slice(last) });
  }
  return out;
});

function fmtTime(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

async function startEdit(): Promise<void> {
  draft.value = props.message.content;
  editing.value = true;
  await nextTick();
  editBox.value?.focus();
}

async function saveEdit(): Promise<void> {
  const content = draft.value.trim();
  if (!content || content === props.message.content) {
    editing.value = false;
    return;
  }
  busy.value = true;
  try {
    await chat.editMessage(props.message, content);
    editing.value = false;
  } finally {
    busy.value = false;
  }
}

async function remove(): Promise<void> {
  if (!confirm("Permanently delete this message? This cannot be undone.")) return;
  await chat.deleteMessage(props.message);
}
</script>

<template>
  <div
    class="group max-w-[70%] rounded-xl transition-shadow"
    :class="[
      own ? 'self-end text-right' : 'self-start',
      { 'opacity-55': message.pending },
      highlighted ? 'ring-2 ring-accent ring-offset-2 ring-offset-shell' : '',
    ]"
  >
    <div class="mb-0.5 flex items-baseline gap-1.5 text-[11px] text-dim" :class="{ 'justify-end': own }">
      <span>{{ senderName }} · {{ fmtTime(message.createdAt) }}</span>
      <span v-if="message.editedAt">(edited)</span>
      <span v-if="message.pending">· sending…</span>
      <template v-if="own && !message.pending && !editing">
        <button
          class="invisible cursor-pointer text-dim hover:text-ink group-hover:visible"
          title="Edit"
          @click="startEdit"
        >
          edit
        </button>
        <button
          class="invisible cursor-pointer text-dim hover:text-danger group-hover:visible"
          title="Delete"
          @click="remove"
        >
          delete
        </button>
      </template>
    </div>

    <div v-if="editing" class="flex w-72 flex-col gap-1.5">
      <textarea
        ref="editBox"
        v-model="draft"
        class="input resize-none text-left"
        rows="2"
        @keydown.enter.exact.prevent="saveEdit"
        @keydown.esc="editing = false"
      />
      <div class="flex justify-end gap-1.5">
        <button class="btn btn-ghost px-2.5 py-1 text-xs" @click="editing = false">
          Cancel
        </button>
        <button class="btn px-2.5 py-1 text-xs" :disabled="busy" @click="saveEdit">
          Save
        </button>
      </div>
    </div>

    <div
      v-else
      class="inline-block rounded-[14px] border px-3.5 py-2 text-left break-words whitespace-pre-wrap"
      :class="own ? 'border-accent bg-accent' : 'border-edge bg-panel'"
    >
      <template v-for="(part, i) in parts" :key="i">
        <a
          v-if="part.url"
          :href="part.url"
          target="_blank"
          rel="noopener noreferrer"
          class="underline"
          :class="own ? 'text-white' : 'text-accent-2'"
        >{{ part.text }}</a>
        <template v-else>{{ part.text }}</template>
      </template>
    </div>
  </div>
</template>
