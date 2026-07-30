import { defineStore } from "pinia";
import { computed, ref } from "vue";
import {
  api,
  clearTokens,
  getRefreshToken,
  hasSession,
  setTokens,
  setUnauthenticatedHandler,
} from "../lib/api.js";
import { clearLocalPrivateKey, ensureUserKeys } from "../lib/e2ee.js";
import type { UserDto } from "../types.js";

interface AuthResponse {
  user: UserDto;
  accessToken: string;
  refreshToken: string;
}

export const useAuthStore = defineStore("auth", () => {
  const stored = localStorage.getItem("user");
  const user = ref<UserDto | null>(stored ? (JSON.parse(stored) as UserDto) : null);
  const isAuthenticated = computed(() => user.value !== null && hasSession());

  function setUser(u: UserDto | null): void {
    user.value = u;
    if (u) localStorage.setItem("user", JSON.stringify(u));
    else localStorage.removeItem("user");
  }

  function applyAuth(res: AuthResponse): void {
    setTokens(res.accessToken, res.refreshToken);
    setUser(res.user);
  }

  async function login(email: string, password: string): Promise<void> {
    applyAuth(await api<AuthResponse>("POST", "/auth/login", { email, password }));
    // Enroll/unlock E2EE keys while the password is in memory. Never blocks login.
    await ensureUserKeys(password).catch(() => {});
  }

  async function register(input: {
    inviteCode: string;
    email: string;
    password: string;
    displayName: string;
  }): Promise<void> {
    applyAuth(await api<AuthResponse>("POST", "/auth/register", input));
    await ensureUserKeys(input.password).catch(() => {});
  }

  /**
   * First-run setup: creates the instance's sole admin when no account exists
   * yet. Same response shape as register, so it signs in directly — including
   * the E2EE enrollment, which the first admin needs as much as anyone.
   */
  async function setup(input: {
    email: string;
    password: string;
    displayName: string;
    setupToken?: string;
  }): Promise<void> {
    applyAuth(await api<AuthResponse>("POST", "/auth/setup", input));
    await ensureUserKeys(input.password).catch(() => {});
  }

  async function logout(): Promise<void> {
    const refreshToken = getRefreshToken();
    if (refreshToken) {
      await api("POST", "/auth/logout", { refreshToken }).catch(() => {});
    }
    clearTokens();
    clearLocalPrivateKey();
    setUser(null);
  }

  /** Session expired server-side (refresh rejected) — drop local state. */
  function sessionExpired(): void {
    clearTokens();
    clearLocalPrivateKey();
    setUser(null);
  }
  setUnauthenticatedHandler(sessionExpired);

  return { user, isAuthenticated, login, register, setup, logout, sessionExpired };
});
