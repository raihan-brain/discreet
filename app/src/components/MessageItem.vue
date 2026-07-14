<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from "vue";
import { useChatStore } from "../stores/chat.js";
import type { MessageDto } from "../types.js";

const props = defineProps<{
  message: MessageDto;
  own: boolean;
  senderName: string;
  highlighted: boolean;
}>();
const emit = defineEmits<{ open: [url: string] }>();

const chat = useChatStore();
const editing = ref(false);
const draft = ref("");
const editBox = ref<HTMLTextAreaElement | null>(null);
const busy = ref(false);

const isImage = computed(() => chat.isAttachmentMessage(props.message));
const descriptor = computed(() => chat.descriptorFor(props.message));
const imageUrl = ref<string | null>(null);
const imageFailed = ref(false);

// Resolve (download + decrypt) the image lazily when the bubble mounts.
async function loadImage(): Promise<void> {
  if (!isImage.value) return;
  imageFailed.value = false;
  const url = await chat.attachmentUrl(props.message);
  if (url) imageUrl.value = url;
  else imageFailed.value = true;
}
onMounted(loadImage);
watch(() => [props.message.attachmentId, props.message.localPreviewUrl], loadImage);

// Aspect-ratio box so the layout doesn't jump while the image loads.
const ratioStyle = computed(() => {
  const d = descriptor.value;
  if (!d?.width || !d?.height) return {};
  const w = Math.min(320, d.width);
  return { width: `${w}px`, aspectRatio: `${d.width} / ${d.height}` };
});

// Text messages: render http(s) links as anchors without ever using v-html.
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
  const what = isImage.value ? "image" : "message";
  if (!confirm(`Permanently delete this ${what}? This cannot be undone.`)) return;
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
          v-if="!isImage"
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

    <!-- editing (text only) -->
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

    <!-- image attachment -->
    <div
      v-else-if="isImage"
      class="inline-block overflow-hidden rounded-[14px] border text-left"
      :class="own ? 'border-accent' : 'border-edge'"
    >
      <div v-if="!descriptor" class="grid h-24 w-40 place-items-center bg-panel text-xs text-dim">
        🔒 Locked image
      </div>
      <template v-else>
        <button
          v-if="imageUrl"
          class="block cursor-zoom-in bg-panel p-0"
          @click="emit('open', imageUrl)"
        >
          <img :src="imageUrl" :style="ratioStyle" class="block max-w-full object-cover" alt="shared image" />
        </button>
        <div v-else-if="imageFailed" class="grid h-24 w-40 place-items-center bg-panel text-xs text-dim">
          ⚠ Couldn't load
        </div>
        <div v-else class="grid place-items-center bg-panel text-xs text-dim" :style="ratioStyle">
          loading…
        </div>
        <p
          v-if="descriptor.caption"
          class="px-3 py-2 break-words whitespace-pre-wrap"
          :class="own ? 'bg-accent' : 'bg-panel'"
        >
          {{ descriptor.caption }}
        </p>
      </template>
    </div>

    <!-- text -->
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
