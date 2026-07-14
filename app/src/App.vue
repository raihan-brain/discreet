<script setup lang="ts">
import { watch } from "vue";
import { useRouter } from "vue-router";
import { useAuthStore } from "./stores/auth.js";

const auth = useAuthStore();
const router = useRouter();

// If the session dies (refresh token rejected/logged out), land on /login.
watch(
  () => auth.isAuthenticated,
  (ok) => {
    if (!ok) void router.push("/login");
  },
);
</script>

<template>
  <router-view />
</template>
