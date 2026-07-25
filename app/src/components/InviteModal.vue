<script setup lang="ts">
import { onMounted, ref } from "vue";
import { api } from "../lib/api.js";

const emit = defineEmits<{ close: [] }>();

type InviteStatus = "pending" | "sent" | "used" | "expired" | "unused";

interface Invite {
  code: string;
  email: string | null;
  grantsAdmin: boolean;
  status: InviteStatus;
  createdAt: string;
  expiresAt: string | null;
  usedAt: string | null;
  usedByName: string | null;
}

const invites = ref<Invite[]>([]);
const error = ref("");
const busy = ref(false);
const copied = ref<string | null>(null);
const inviteEmail = ref("");

async function load(): Promise<void> {
  const res = await api<{ invites: Invite[] }>("GET", "/admin/invites");
  invites.value = res.invites;
}

onMounted(() => void load());

async function run(fn: () => Promise<unknown>): Promise<void> {
  error.value = "";
  busy.value = true;
  try {
    await fn();
    await load();
  } catch (err) {
    error.value = err instanceof Error ? err.message : "something went wrong";
  } finally {
    busy.value = false;
  }
}

async function sendEmailInvite(): Promise<void> {
  const email = inviteEmail.value.trim();
  if (!email) return;
  await run(async () => {
    await api("POST", "/admin/invites", { email });
    inviteEmail.value = "";
  });
}

const generate = () => run(() => api("POST", "/admin/invites", {}));
const resend = (code: string) => run(() => api("POST", `/admin/invites/${code}/resend`));

async function copy(code: string): Promise<void> {
  await navigator.clipboard.writeText(code);
  copied.value = code;
  setTimeout(() => (copied.value = null), 1500);
}

const STATUS_LABEL: Record<InviteStatus, string> = {
  pending: "awaiting email confirmation",
  sent: "invite emailed",
  used: "joined",
  expired: "link expired",
  unused: "unused",
};
</script>

<template>
  <div
    class="fixed inset-0 z-10 grid place-items-center bg-black/55"
    @click.self="emit('close')"
  >
    <div
      class="flex max-h-[80vh] w-[460px] flex-col gap-3 rounded-2xl border border-edge bg-panel p-5.5"
    >
      <h2 class="text-[19px] font-bold">Invites</h2>
      <p class="text-[13px] text-dim">
        Invite by email — the recipient confirms their address, then we send them
        their code. Or generate a code to share yourself.
      </p>

      <form class="flex gap-2" @submit.prevent="sendEmailInvite">
        <input
          v-model="inviteEmail"
          class="input flex-1"
          type="email"
          required
          placeholder="name@example.com"
          autocomplete="off"
        />
        <button class="btn" type="submit" :disabled="busy || !inviteEmail.trim()">
          Send invite
        </button>
      </form>

      <div class="flex flex-col gap-1.5 overflow-y-auto">
        <div
          v-for="inv in invites"
          :key="inv.code"
          class="flex items-center justify-between gap-2.5 rounded-[10px] border border-edge px-3 py-2"
        >
          <div class="flex min-w-0 flex-col">
            <span class="truncate text-sm">
              {{ inv.email ?? "—" }}
              <span v-if="inv.grantsAdmin" class="text-xs text-accent">· admin</span>
            </span>
            <span class="text-xs text-dim">
              {{ STATUS_LABEL[inv.status]
              }}<template v-if="inv.usedByName"> · {{ inv.usedByName }}</template>
            </span>
          </div>

          <div class="flex shrink-0 items-center gap-1.5">
            <!-- Manual invite: expose the code to copy. -->
            <button
              v-if="inv.status === 'unused'"
              class="btn btn-ghost px-2.5 py-1 text-xs"
              @click="copy(inv.code)"
            >
              {{ copied === inv.code ? "Copied!" : "Copy code" }}
            </button>
            <!-- Email invite still awaiting confirmation: allow a resend. -->
            <button
              v-else-if="inv.status === 'pending' || inv.status === 'expired'"
              class="btn btn-ghost px-2.5 py-1 text-xs"
              :disabled="busy"
              @click="resend(inv.code)"
            >
              Resend
            </button>
          </div>
        </div>
        <p v-if="invites.length === 0" class="text-[13px] text-dim">No invites yet.</p>
      </div>

      <p v-if="error" class="text-[13px] text-danger">{{ error }}</p>
      <div class="flex justify-end gap-2">
        <button class="btn btn-ghost" @click="emit('close')">Close</button>
        <button class="btn btn-ghost" :disabled="busy" @click="generate">
          Generate code
        </button>
      </div>
    </div>
  </div>
</template>
