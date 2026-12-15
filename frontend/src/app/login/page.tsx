"use client";

import React, { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useAuth } from "@/components/AuthProvider";
import { ApiErrorAlert, LoadingState, ToastBanner } from "@/components/Feedback";
import { type ApiClientError, toApiClientError } from "@/lib/api-client";
import { resolvePostLoginTarget } from "@/lib/format";

function LoginFormContent() {
  const { user, loading, login } = useAuth();
  const router = useRouter();
  const searchParams = useSearchParams();

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<ApiClientError | null>(null);

  const registeredFlag = searchParams.get("registered") === "1";
  const nextParam = searchParams.get("next");

  useEffect(() => {
    if (!loading && user) {
      router.replace(resolvePostLoginTarget(nextParam, user.role));
    }
  }, [loading, user, nextParam, router]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const profile = await login(email, password);
      router.replace(resolvePostLoginTarget(nextParam, profile.role));
    } catch (err) {
      setError(toApiClientError(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-4 py-8">
      <div
        data-testid="login-card-panel"
        className="rounded-lg border border-slate-200 bg-white p-6 shadow-sm"
      >
        <h1
          data-testid="login-heading-text"
          className="text-xl font-bold text-slate-900"
        >
          Masuk ke NusaBill
        </h1>
        <p className="mt-1 text-xs text-slate-600">
          Mini Billing & Order Management Portal
        </p>

        {registeredFlag && (
          <div className="mt-4">
            <ToastBanner message="Registrasi berhasil! Silakan masuk dengan akun Anda." />
          </div>
        )}

        <form onSubmit={handleSubmit} className="mt-4 space-y-4">
          <ApiErrorAlert area="login" error={error} />

          <div>
            <label
              htmlFor="login-email"
              className="block text-xs font-medium text-slate-700"
            >
              Email
            </label>
            <input
              id="login-email"
              type="email"
              required
              autoComplete="email"
              data-testid="login-email-input"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="customer@nusabill.test"
              className="mt-1 w-full rounded border border-slate-300 px-3 py-2 text-sm"
            />
          </div>

          <div>
            <label
              htmlFor="login-password"
              className="block text-xs font-medium text-slate-700"
            >
              Password
            </label>
            <input
              id="login-password"
              type="password"
              required
              autoComplete="current-password"
              data-testid="login-password-input"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Password123"
              className="mt-1 w-full rounded border border-slate-300 px-3 py-2 text-sm"
            />
          </div>

          <button
            type="submit"
            disabled={submitting}
            data-testid="login-submit-button"
            className="w-full rounded bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {submitting ? "Memproses..." : "Masuk"}
          </button>
        </form>

        <p className="mt-4 text-center text-xs text-slate-600">
          Belum punya akun Customer?{" "}
          <Link
            href="/register"
            data-testid="login-register-link"
            className="font-semibold text-slate-900 underline"
          >
            Daftar Sekarang
          </Link>
        </p>
      </div>
    </main>
  );
}

export default function LoginPage() {
  return (
    <Suspense
      fallback={
        <main className="mx-auto max-w-md p-6">
          <LoadingState area="login" />
        </main>
      }
    >
      <LoginFormContent />
    </Suspense>
  );
}
