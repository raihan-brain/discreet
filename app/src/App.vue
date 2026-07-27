<script setup lang="ts">
import { watch } from "vue";
import { useRouter } from "vue-router";
import { useAuthStore } from "./stores/auth.js";
import { setUnreadBadge } from "./lib/badge.js";

const auth = useAuthStore();
const router = useRouter();

// If an authenticated session dies while sitting on a protected route
// (refresh token rejected, logged out), bounce back to /login. Also covers
// app boot: clears any stale OS-level badge left over from a previous run
// that didn't shut down gracefully — the badge must never show while nobody
// is authenticated.
//
// Deliberately does NOT redirect when the current route doesn't require
// auth: on cold boot this watcher's `immediate` callback can fire before
// the router finishes resolving the actually-requested URL, and an
// unconditional redirect here would hijack public routes (/verify-invite,
// /reset-password) away from whatever link the user actually clicked. The
// router's own beforeEach guard already handles "protected route + logged
// out" for real navigations; this watcher only needs to cover the
// route-doesn't-change case of a session dying in place.
watch(
  () => auth.isAuthenticated,
  (ok) => {
    if (!ok) {
      setUnreadBadge(0);
      if (router.currentRoute.value.meta.requiresAuth) void router.push("/login");
    }
  },
  { immediate: true },
);
</script>

<template>
  <router-view />
</template>
