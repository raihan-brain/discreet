<script setup lang="ts">
import { onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { api } from "../lib/api.js";

const route = useRoute();
const router = useRouter();

const state = ref<"verifying" | "ok" | "error">("verifying");
const message = ref("");

async function verify(): Promise<void> {
  const token = String(route.query.token ?? "");
  if (!token) {
    state.value = "error";
    message.value = "This link is missing its verification token.";
    return;
  }
  try {
    const res = await api<{ email: string; code: string }>("POST", "/auth/verify-invite", {
      token,
    });
    state.value = "ok";
    message.value = res.email;
    // Hand the confirmed address straight to registration, code prefilled.
    setTimeout(() => {
      void router.replace({
        path: "/login",
        query: { code: res.code, email: res.email },
      });
    }, 1400);
  } catch (err) {
    state.value = "error";
    message.value = err instanceof Error ? err.message : "verification failed";
  }
}

onMounted(() => void verify());
</script>

<template>
  <div class="grid h-full place-items-center">
    <div class="flex w-90 flex-col gap-3 rounded-2xl border border-edge bg-panel p-7 text-center">
      <h1 class="text-[22px] font-bold">Chat</h1>

      <template v-if="state === 'verifying'">
        <p class="text-dim">Confirming your email…</p>
      </template>

      <template v-else-if="state === 'ok'">
        <p class="text-[15px]">✅ Email confirmed</p>
        <p class="text-[13px] text-dim">
          We've sent your invite to <strong>{{ message }}</strong>. Taking you to
          sign-up…
        </p>
      </template>

      <template v-else>
        <p class="text-[15px] text-danger">Couldn't confirm this link</p>
        <p class="text-[13px] text-dim">{{ message }}</p>
        <button class="btn mt-1" @click="router.replace('/login')">Go to sign in</button>
      </template>
    </div>
  </div>
</template>
