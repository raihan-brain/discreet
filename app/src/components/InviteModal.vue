<script setup lang="ts">
import { onMounted, ref } from "vue";
import { api } from "../lib/api.js";

const emit = defineEmits<{ close: [] }>();

interface Invite {
  code: string;
  grantsAdmin: boolean;
  createdAt: string;
  expiresAt: string | null;
  usedAt: string | null;
  usedByName: string | null;
}

const invites = ref<Invite[]>([]);
const error = ref("");
const busy = ref(false);
const copied = ref<string | null>(null);

async function load(): Promise<void> {
  const res = await api<{ invites: Invite[] }>("GET", "/admin/invites");
  invites.value = res.invites;
}

onMounted(() => void load());

async function generate(): Promise<void> {
  error.value = "";
  busy.value = true;
  try {
    await api("POST", "/admin/invites", {});
    await load();
  } catch (err) {
    error.value = err instanceof Error ? err.message : "failed to create invite";
  } finally {
    busy.value = false;
  }
}

async function copy(code: string): Promise<void> {
  await navigator.clipboard.writeText(code);
  copied.value = code;
  setTimeout(() => (copied.value = null), 1500);
}
</script>

<template>
  <div
    class="fixed inset-0 z-10 grid place-items-center bg-black/55"
    @click.self="emit('close')"
  >
    <div
      class="flex max-h-[80vh] w-[440px] flex-col gap-3 rounded-2xl border border-edge bg-panel p-5.5"
    >
      <h2 class="text-[19px] font-bold">Invites</h2>
      <p class="text-[13px] text-dim">
        Generate a code and send it privately. One code, one account.
      </p>

      <div class="flex flex-col gap-1.5 overflow-y-auto">
        <div
          v-for="inv in invites"
          :key="inv.code"
          class="flex items-center justify-between gap-2.5 rounded-[10px] border border-edge px-3 py-2"
        >
          <code class="text-sm">{{ inv.code }}</code>
          <span v-if="inv.usedAt" class="text-xs text-dim">
            used by {{ inv.usedByName }}
          </span>
          <button v-else class="btn btn-ghost px-2.5 py-1 text-xs" @click="copy(inv.code)">
            {{ copied === inv.code ? "Copied!" : "Copy" }}
          </button>
        </div>
        <p v-if="invites.length === 0" class="text-[13px] text-dim">No invites yet.</p>
      </div>

      <p v-if="error" class="text-[13px] text-danger">{{ error }}</p>
      <div class="flex justify-end gap-2">
        <button class="btn btn-ghost" @click="emit('close')">Close</button>
        <button class="btn" :disabled="busy" @click="generate">Generate invite</button>
      </div>
    </div>
  </div>
</template>
