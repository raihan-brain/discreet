import { createRouter, createWebHashHistory } from "vue-router";
import { useAuthStore } from "./stores/auth.js";
import LoginView from "./views/LoginView.vue";
import ChatView from "./views/ChatView.vue";
import VerifyInviteView from "./views/VerifyInviteView.vue";
import ResetPasswordView from "./views/ResetPasswordView.vue";

// Hash history: works identically under Vite dev, tauri:// and file:// origins.
export const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: "/", component: ChatView, meta: { requiresAuth: true } },
    { path: "/login", component: LoginView },
    // Landing page for the emailed verification link (public).
    { path: "/verify-invite", component: VerifyInviteView },
    // Landing page for the emailed password-reset link (public).
    { path: "/reset-password", component: ResetPasswordView },
  ],
});

router.beforeEach((to) => {
  const auth = useAuthStore();
  if (to.meta.requiresAuth && !auth.isAuthenticated) return "/login";
  if (to.path === "/login" && auth.isAuthenticated) return "/";
  return true;
});
