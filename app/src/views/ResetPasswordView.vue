<script setup lang="ts">
import { ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { api } from "../lib/api.js";

const route = useRoute();
const router = useRouter();

const token = ref("");
const password = ref("");
const confirmPassword = ref("");
const state = ref<"form" | "success" | "missing-token">("form");
const error = ref("");
const busy = ref(false);

// A watcher, not onMounted: navigating between two URLs that resolve to this
// same route (e.g. /reset-password -> /reset-password?token=...) reuses the
// component instance rather than remounting it, so onMounted alone would
// miss a token that arrives after the initial mount.
watch(
  () => route.query.token,
  (t) => {
    token.value = typeof t === "string" ? t : "";
    if (state.value !== "success") state.value = token.value ? "form" : "missing-token";
  },
  { immediate: true },
);

async function submit(): Promise<void> {
  error.value = "";
  if (password.value !== confirmPassword.value) {
    error.value = "Passwords don't match.";
    return;
  }
  busy.value = true;
  try {
    await api("POST", "/auth/reset-password", {
      token: token.value,
      newPassword: password.value,
    });
    state.value = "success";
    setTimeout(() => void router.replace("/login"), 1800);
  } catch (err) {
    error.value = err instanceof Error ? err.message : "something went wrong";
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div class="grid h-full place-items-center">
    <div class="flex w-90 flex-col gap-3.5 rounded-2xl border border-edge bg-panel p-7">
      <h1 class="text-[22px] font-bold">Chat</h1>

      <template v-if="state === 'success'">
        <p class="text-[15px]">✅ Password updated</p>
        <p class="text-[13px] text-dim">
          Every other signed-in session has been signed out for safety. Taking
          you to sign in…
        </p>
      </template>

      <template v-else-if="state === 'missing-token'">
        <p class="text-[15px] text-danger">Couldn't use this link</p>
        <p class="text-[13px] text-dim">
          This link is missing its reset token — copy the full link from the
          email, or request a new one from the sign-in page.
        </p>
        <button class="btn mt-1" @click="router.replace('/login')">Go to sign in</button>
      </template>

      <template v-else>
        <p class="-mt-2 mb-1 text-sm text-dim">Choose a new password.</p>
        <form class="flex flex-col gap-3.5" @submit.prevent="submit">
          <label class="flex flex-col gap-1 text-[13px] text-dim">
            New password
            <input
              v-model="password"
              class="input"
              type="password"
              required
              minlength="8"
              autocomplete="new-password"
            />
          </label>
          <label class="flex flex-col gap-1 text-[13px] text-dim">
            Confirm password
            <input
              v-model="confirmPassword"
              class="input"
              type="password"
              required
              minlength="8"
              autocomplete="new-password"
            />
          </label>
          <p v-if="error" class="text-[13px] text-danger">{{ error }}</p>
          <button type="submit" class="btn" :disabled="busy">Set new password</button>
        </form>
      </template>
    </div>
  </div>
</template>
