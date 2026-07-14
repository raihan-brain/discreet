import { createRouter, createWebHashHistory } from "vue-router";
import { useAuthStore } from "./stores/auth.js";
import LoginView from "./views/LoginView.vue";
import ChatView from "./views/ChatView.vue";

// Hash history: works identically under Vite dev, tauri:// and file:// origins.
export const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: "/", component: ChatView, meta: { requiresAuth: true } },
    { path: "/login", component: LoginView },
  ],
});

router.beforeEach((to) => {
  const auth = useAuthStore();
  if (to.meta.requiresAuth && !auth.isAuthenticated) return "/login";
  if (to.path === "/login" && auth.isAuthenticated) return "/";
  return true;
});
