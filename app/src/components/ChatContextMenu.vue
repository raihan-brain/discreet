<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from "vue";
import { useFriendsStore, type MuteDuration } from "../stores/friends.js";

const props = defineProps<{ x: number; y: number; userId: string; displayName: string }>();
const emit = defineEmits<{ close: [] }>();
const friends = useFriendsStore();

const menu = ref<HTMLElement | null>(null);
// Clamp so the menu never renders off the right/bottom edge of the window.
const style = computed(() => {
  const width = 192;
  const height = 160;
  const left = Math.min(props.x, window.innerWidth - width - 8);
  const top = Math.min(props.y, window.innerHeight - height - 8);
  return { left: `${Math.max(8, left)}px`, top: `${Math.max(8, top)}px` };
});

const muted = computed(() => friends.isMuted(props.userId));

function mute(duration: MuteDuration): void {
  void friends.mute(props.userId, duration);
  emit("close");
}

function unmute(): void {
  void friends.unmute(props.userId);
  emit("close");
}

function onKeydown(e: KeyboardEvent): void {
  if (e.key === "Escape") emit("close");
}

onMounted(() => window.addEventListener("keydown", onKeydown));
onUnmounted(() => window.removeEventListener("keydown", onKeydown));
</script>

<template>
  <div
    class="fixed inset-0 z-20"
    @click="emit('close')"
    @contextmenu.prevent="emit('close')"
  >
    <div
      ref="menu"
      class="absolute flex w-48 flex-col overflow-hidden rounded-[10px] border border-edge bg-panel py-1 shadow-lg"
      :style="style"
      @click.stop
    >
      <p class="truncate border-b border-edge px-3 py-1.5 text-xs text-dim">
        {{ displayName }}
      </p>
      <button
        v-if="muted"
        class="cursor-pointer px-3 py-1.5 text-left text-sm hover:bg-panel-2"
        @click="unmute"
      >
        🔔 Unmute
      </button>
      <template v-else>
        <button
          class="cursor-pointer px-3 py-1.5 text-left text-sm hover:bg-panel-2"
          @click="mute('1h')"
        >
          🔇 Mute for 1 hour
        </button>
        <button
          class="cursor-pointer px-3 py-1.5 text-left text-sm hover:bg-panel-2"
          @click="mute('1d')"
        >
          🔇 Mute for 1 day
        </button>
        <button
          class="cursor-pointer px-3 py-1.5 text-left text-sm hover:bg-panel-2"
          @click="mute('forever')"
        >
          🔇 Mute until I unmute
        </button>
      </template>
    </div>
  </div>
</template>
