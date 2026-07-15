<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { api } from "../lib/api.js";
import { useAuthStore } from "../stores/auth.js";
import { useChatStore } from "../stores/chat.js";
import type { SpaceDto } from "../types.js";

// One modal, two modes: `space` null → create a new space; otherwise manage it.
const props = defineProps<{ space: SpaceDto | null }>();
const emit = defineEmits<{ close: [] }>();

const auth = useAuthStore();
const chat = useChatStore();

const name = ref(props.space?.name ?? "");
const channelName = ref("");
const error = ref("");
const busy = ref(false);

interface DirectoryUser {
  id: string;
  displayName: string;
}
const directory = ref<DirectoryUser[]>([]);
onMounted(async () => {
  if (props.space) {
    const res = await api<{ users: DirectoryUser[] }>("GET", "/users");
    directory.value = res.users;
  }
});

// Live view of the space (store refreshes on space.updated events).
const live = computed(() =>
  props.space ? (chat.spaces.find((s) => s.id === props.space!.id) ?? null) : null,
);
const myRole = computed(() => live.value?.myRole ?? "member");
const canManage = computed(() => myRole.value === "owner" || myRole.value === "admin");
const nonMembers = computed(() => {
  const memberIds = new Set(live.value?.members.map((m) => m.id) ?? []);
  return directory.value.filter((u) => !memberIds.has(u.id));
});
const channels = computed(() => (live.value ? chat.channelsOf(live.value.id) : []));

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

const create = () =>
  run(async () => {
    if (!name.value.trim()) return;
    await chat.createSpace(name.value.trim());
    emit("close");
  });

const rename = () =>
  run(async () => {
    if (live.value && name.value.trim() && name.value.trim() !== live.value.name) {
      await chat.renameSpace(live.value.id, name.value.trim());
    }
  });

const addChannel = () =>
  run(async () => {
    if (!live.value || !channelName.value.trim()) return;
    await chat.createChannel(live.value.id, channelName.value.trim());
    channelName.value = "";
  });

const removeChannel = (chatId: string, title: string) =>
  run(async () => {
    if (!live.value) return;
    if (!confirm(`Delete #${title} and ALL its messages permanently?`)) return;
    await chat.deleteChannel(live.value.id, chatId);
  });

const addMember = (userId: string) =>
  run(() => chat.addSpaceMember(live.value!.id, userId));

const removeMember = (userId: string, label: string) =>
  run(async () => {
    if (!confirm(`Remove ${label} from the space?`)) return;
    await chat.removeSpaceMember(live.value!.id, userId);
  });

const toggleRole = (userId: string, current: string) =>
  run(() =>
    chat.setSpaceRole(live.value!.id, userId, current === "admin" ? "member" : "admin"),
  );

const leave = () =>
  run(async () => {
    if (!confirm("Leave this space?")) return;
    await chat.removeSpaceMember(live.value!.id, auth.user!.id);
    emit("close");
  });

const destroy = () =>
  run(async () => {
    if (!confirm(`Delete "${live.value!.name}" with ALL channels and messages? This cannot be undone.`)) return;
    await chat.deleteSpace(live.value!.id);
    emit("close");
  });
</script>

<template>
  <div
    class="fixed inset-0 z-10 grid place-items-center bg-black/55"
    @click.self="emit('close')"
  >
    <div
      class="flex max-h-[85vh] w-[460px] flex-col gap-3 overflow-y-auto rounded-2xl border border-edge bg-panel p-5.5"
    >
      <!-- create mode -->
      <template v-if="!live">
        <h2 class="text-[19px] font-bold">New space</h2>
        <p class="text-[13px] text-dim">
          A space groups channels and members — like a family or hobby hub. You'll
          be the owner, and a <b>#general</b> channel is created for you.
        </p>
        <input v-model="name" class="input" placeholder="Space name" maxlength="80" @keydown.enter="create" />
        <p v-if="error" class="text-[13px] text-danger">{{ error }}</p>
        <div class="flex justify-end gap-2">
          <button class="btn btn-ghost" @click="emit('close')">Cancel</button>
          <button class="btn" :disabled="!name.trim() || busy" @click="create">Create space</button>
        </div>
      </template>

      <!-- manage mode -->
      <template v-else>
        <h2 class="text-[19px] font-bold">{{ live.name }}</h2>
        <p class="text-xs text-dim">Your role: {{ myRole }}</p>

        <template v-if="canManage">
          <label class="text-[13px] text-dim">Space name</label>
          <div class="flex gap-2">
            <input v-model="name" class="input" maxlength="80" />
            <button class="btn px-3" :disabled="busy || !name.trim()" @click="rename">Save</button>
          </div>
        </template>

        <h3 class="mt-1 text-sm font-semibold">Channels</h3>
        <div class="flex flex-col gap-1">
          <div
            v-for="c in channels"
            :key="c.id"
            class="flex items-center justify-between rounded-[10px] border border-edge px-3 py-1.5"
          >
            <span class="text-sm"># {{ c.title }}</span>
            <button
              v-if="canManage && channels.length > 1"
              class="cursor-pointer text-xs text-dim hover:text-danger"
              @click="removeChannel(c.id, c.title ?? '')"
            >
              delete
            </button>
          </div>
        </div>
        <div v-if="canManage" class="flex gap-2">
          <input
            v-model="channelName"
            class="input"
            placeholder="new-channel"
            maxlength="80"
            @keydown.enter="addChannel"
          />
          <button class="btn px-3" :disabled="busy || !channelName.trim()" @click="addChannel">
            Add
          </button>
        </div>

        <h3 class="mt-1 text-sm font-semibold">Members</h3>
        <div class="flex flex-col gap-1">
          <div
            v-for="m in live.members"
            :key="m.id"
            class="flex items-center gap-2 rounded-[10px] border border-edge px-3 py-1.5"
          >
            <span class="min-w-0 truncate text-sm">{{ m.displayName }}</span>
            <span
              class="rounded-full px-1.5 text-[11px]"
              :class="m.role === 'owner' ? 'bg-accent' : m.role === 'admin' ? 'bg-panel-2 border border-edge' : 'text-dim'"
            >
              {{ m.role }}
            </span>
            <span class="ml-auto flex gap-2">
              <button
                v-if="myRole === 'owner' && m.role !== 'owner'"
                class="cursor-pointer text-xs text-dim hover:text-ink"
                @click="toggleRole(m.id, m.role)"
              >
                {{ m.role === "admin" ? "demote" : "make admin" }}
              </button>
              <button
                v-if="canManage && m.role !== 'owner' && (m.role !== 'admin' || myRole === 'owner') && m.id !== auth.user?.id"
                class="cursor-pointer text-xs text-dim hover:text-danger"
                @click="removeMember(m.id, m.displayName)"
              >
                remove
              </button>
            </span>
          </div>
        </div>

        <template v-if="canManage && nonMembers.length > 0">
          <label class="text-[13px] text-dim">Add member</label>
          <div class="flex max-h-32 flex-col gap-1 overflow-y-auto">
            <button
              v-for="u in nonMembers"
              :key="u.id"
              class="flex cursor-pointer justify-between rounded-[10px] border border-edge px-3 py-1.5 text-left text-sm hover:bg-panel-2"
              :disabled="busy"
              @click="addMember(u.id)"
            >
              <span>{{ u.displayName }}</span>
              <span class="text-xs text-dim">+ add</span>
            </button>
          </div>
        </template>

        <p v-if="error" class="text-[13px] text-danger">{{ error }}</p>
        <div class="mt-1 flex justify-between gap-2">
          <span class="flex gap-2">
            <button v-if="myRole !== 'owner'" class="btn btn-ghost text-danger" @click="leave">
              Leave space
            </button>
            <button v-if="myRole === 'owner'" class="btn btn-ghost text-danger" @click="destroy">
              Delete space
            </button>
          </span>
          <button class="btn btn-ghost" @click="emit('close')">Close</button>
        </div>
      </template>
    </div>
  </div>
</template>
