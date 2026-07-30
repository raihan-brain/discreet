<script setup lang="ts">
import { onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { api } from "../lib/api.js";
import { useAuthStore } from "../stores/auth.js";

const auth = useAuthStore();
const router = useRouter();
const route = useRoute();

// Arriving from a verified invite email (/login?code=…&email=…): jump straight
// into the register form with the code and address filled in.
const prefillCode = typeof route.query.code === "string" ? route.query.code : "";
const prefillEmail = typeof route.query.email === "string" ? route.query.email : "";

const mode = ref<"login" | "register" | "forgot">(prefillCode ? "register" : "login");
const email = ref(prefillEmail);
const password = ref("");
const displayName = ref("");
const inviteCode = ref(prefillCode);
const error = ref("");
const busy = ref(false);
const forgotSent = ref(false);

// A brand-new server has no account to sign in with and no admin to invite you,
// so sign-in is a dead end — send the first visitor to /setup instead. Checked
// here rather than in a router guard, which would make every navigation await a
// round-trip. Failures are ignored: the sign-in form is the right fallback.
const needsSetup = ref(false);
onMounted(() => {
  void api<{ needsSetup: boolean }>("GET", "/auth/setup-status")
    .then((status) => {
      needsSetup.value = status.needsSetup;
    })
    .catch(() => {});
});

async function submit(): Promise<void> {
  error.value = "";
  busy.value = true;
  try {
    if (mode.value === "login") {
      await auth.login(email.value, password.value);
    } else {
      await auth.register({
        inviteCode: inviteCode.value.trim(),
        email: email.value,
        password: password.value,
        displayName: displayName.value,
      });
    }
    void router.push("/");
  } catch (err) {
    error.value = err instanceof Error ? err.message : "something went wrong";
  } finally {
    busy.value = false;
  }
}

async function sendResetLink(): Promise<void> {
  error.value = "";
  busy.value = true;
  try {
    await api("POST", "/auth/forgot-password", { email: email.value });
    forgotSent.value = true;
  } catch (err) {
    error.value = err instanceof Error ? err.message : "something went wrong";
  } finally {
    busy.value = false;
  }
}

function goToForgot(): void {
  error.value = "";
  forgotSent.value = false;
  mode.value = "forgot";
}

function backToSignIn(): void {
  error.value = "";
  forgotSent.value = false;
  mode.value = "login";
}

const tabClass = (active: boolean) =>
  active
    ? "btn"
    : "inline-flex cursor-pointer items-center justify-center rounded-[10px] border border-edge px-3.5 py-2 text-dim transition-colors hover:bg-panel-2 hover:text-ink";
</script>

<template>
  <div class="grid h-full place-items-center">
    <form
      class="flex w-90 flex-col gap-3.5 rounded-2xl border border-edge bg-panel p-7"
      @submit.prevent="mode === 'forgot' ? sendResetLink() : submit()"
    >
      <h1 class="text-[26px] font-bold">Chat</h1>
      <p class="-mt-2 mb-1 text-sm text-dim">Private, invite-only.</p>

      <div
        v-if="needsSetup"
        class="flex flex-col gap-2 rounded-[10px] border border-edge bg-panel-2 p-3"
      >
        <p class="text-[13px] text-dim">
          This server has no accounts yet. Set it up to create the admin account.
        </p>
        <button type="button" class="btn" @click="router.push('/setup')">
          Set up this server
        </button>
      </div>

      <div v-if="mode !== 'forgot'" class="grid grid-cols-2 gap-1.5">
        <button type="button" :class="tabClass(mode === 'login')" @click="mode = 'login'">
          Sign in
        </button>
        <button
          type="button"
          :class="tabClass(mode === 'register')"
          @click="mode = 'register'"
        >
          Join with invite
        </button>
      </div>

      <template v-if="mode === 'forgot'">
        <p class="text-[13px] text-dim">
          Enter your account email and we'll send a link to set a new password.
        </p>

        <template v-if="forgotSent">
          <p class="text-[13px] text-online">
            If that email has an account, a reset link is on its way — check
            your inbox.
          </p>
          <button type="button" class="btn" @click="backToSignIn">Back to sign in</button>
        </template>
        <template v-else>
          <label class="flex flex-col gap-1 text-[13px] text-dim">
            Email
            <input v-model="email" class="input" type="email" required autocomplete="username" />
          </label>
          <p v-if="error" class="text-[13px] text-danger">{{ error }}</p>
          <button type="submit" class="btn" :disabled="busy || !email.trim()">
            Send reset link
          </button>
          <button
            type="button"
            class="cursor-pointer self-center text-[12px] text-dim hover:text-ink"
            @click="backToSignIn"
          >
            Back to sign in
          </button>
        </template>
      </template>

      <template v-else>
        <label v-if="mode === 'register'" class="flex flex-col gap-1 text-[13px] text-dim">
          Invite code
          <input v-model="inviteCode" class="input" required autocomplete="off" />
        </label>
        <label v-if="mode === 'register'" class="flex flex-col gap-1 text-[13px] text-dim">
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
            :minlength="mode === 'register' ? 8 : undefined"
            :autocomplete="mode === 'register' ? 'new-password' : 'current-password'"
          />
        </label>
        <button
          v-if="mode === 'login'"
          type="button"
          class="cursor-pointer self-start text-[12px] text-dim hover:text-ink"
          @click="goToForgot"
        >
          Forgot password?
        </button>

        <p v-if="error" class="text-[13px] text-danger">{{ error }}</p>
        <button type="submit" class="btn" :disabled="busy">
          {{ mode === "login" ? "Sign in" : "Create account" }}
        </button>
      </template>
    </form>
  </div>
</template>
