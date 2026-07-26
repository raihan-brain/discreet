<script setup lang="ts">
import { watch } from "vue";
import { useRouter } from "vue-router";
import { useAuthStore } from "./stores/auth.js";
import { setUnreadBadge } from "./lib/badge.js";

const auth = useAuthStore();
const router = useRouter();

// If the session dies (refresh token rejected/logged out), land on /login.
// Also covers app boot: clears any stale OS-level badge left over from a
// previous run that didn't shut down gracefully (e.g. closed, not logged
// out) — the badge must never show while nobody is authenticated.
watch(
  () => auth.isAuthenticated,
  (ok) => {
    if (!ok) {
      setUnreadBadge(0);
      void router.push("/login");
    }
  },
  { immediate: true },
);
</script>

<template>
  <router-view />
</template>
