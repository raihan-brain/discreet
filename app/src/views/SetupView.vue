<script setup lang="ts">
import { onMounted, ref } from "vue";
import { useRouter } from "vue-router";
import { api } from "../lib/api.js";
import { useAuthStore } from "../stores/auth.js";

const auth = useAuthStore();
const router = useRouter();

interface SetupStatus {
  needsSetup: boolean;
  tokenRequired?: boolean;
}

const state = ref<"checking" | "ready" | "done">("checking");
const tokenRequired = ref(false);
const displayName = ref("");
const email = ref("");
const password = ref("");
const setupToken = ref("");
const error = ref("");
const busy = ref(false);

// Setup is a one-shot: if an account already exists this page has no reason to
// render, so hand off to sign-in rather than showing a form that can only 409.
async function checkStatus(): Promise<void> {
  try {
    const status = await api<SetupStatus>("GET", "/auth/setup-status");
    if (!status.needsSetup) {
      state.value = "done";
      void router.replace("/login");
      return;
    }
    tokenRequired.value = status.tokenRequired ?? false;
    state.value = "ready";
  } catch (err) {
    error.value = err instanceof Error ? err.message : "couldn't reach the server";
    state.value = "ready";
  }
}

onMounted(() => void checkStatus());

async function submit(): Promise<void> {
  error.value = "";
  busy.value = true;
  try {
    await auth.setup({
      email: email.value,
      password: password.value,
      displayName: displayName.value,
      // Omitted entirely when not required, so dev doesn't send an empty string.
      ...(setupToken.value.trim() ? { setupToken: setupToken.value.trim() } : {}),
    });
    void router.push("/");
  } catch (err) {
    error.value = err instanceof Error ? err.message : "something went wrong";
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div class="grid h-full place-items-center">
    <form
      class="flex w-90 flex-col gap-3.5 rounded-2xl border border-edge bg-panel p-7"
      @submit.prevent="submit"
    >
      <h1 class="text-[26px] font-bold">Chat</h1>

      <template v-if="state === 'checking'">
        <p class="text-sm text-dim">Checking this server…</p>
      </template>

      <template v-else-if="state === 'ready'">
        <p class="-mt-2 mb-1 text-sm text-dim">
          This server has no accounts yet. Create the admin account — everyone
          else joins by invite from here on.
        </p>

        <label class="flex flex-col gap-1 text-[13px] text-dim">
          Display name
          <input v-model="displayName" class="input" required maxlength="64" />
        </label>
        <label class="flex flex-col gap-1 text-[13px] text-dim">
          Email
          <input v-model="email" class="input" type="email" required autocomplete="username" />
        </label>
        <label class="flex flex-col gap-1 text-[13px] text-dim">
          Password
          <input
            v-model="password"
            class="input"
            type="password"
            required
            minlength="8"
            autocomplete="new-password"
          />
        </label>
        <label v-if="tokenRequired" class="flex flex-col gap-1 text-[13px] text-dim">
          Setup token
          <input v-model="setupToken" class="input" required autocomplete="off" />
          <span class="text-[12px] text-dim">
            The <code>SETUP_TOKEN</code> value set on the server.
          </span>
        </label>

        <p v-if="error" class="text-[13px] text-danger">{{ error }}</p>
        <button type="submit" class="btn" :disabled="busy">Create admin account</button>
        <button
          type="button"
          class="cursor-pointer self-center text-[12px] text-dim hover:text-ink"
          @click="router.replace('/login')"
        >
          Back to sign in
        </button>
      </template>
    </form>
  </div>
</template>
