"use client";

import React, { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ApiErrorAlert } from "@/components/Feedback";
import { type ApiClientError, apiRequest, toApiClientError } from "@/lib/api-client";
import type { UserProfile } from "@/lib/types";

export default function RegisterPage() {
  const router = useRouter();

  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<ApiClientError | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await apiRequest<UserProfile>("/auth/register", {
        method: "POST",
        body: {
          full_name: fullName,
          email,
          password,
        },
      });
      router.push("/login?registered=1");
    } catch (err) {
      setError(toApiClientError(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-4 py-8">
      <div
        data-testid="register-card-panel"
        className="rounded-lg border border-slate-200 bg-white p-6 shadow-sm"
      >
        <h1
          data-testid="register-heading-text"
          className="text-xl font-bold text-slate-900"
        >
          Daftar Akun Customer
        </h1>
        <p className="mt-1 text-xs text-slate-600">
          Password minimal 8 karakter dengan kombinasi huruf dan angka.
        </p>

        <form onSubmit={handleSubmit} className="mt-4 space-y-4">
          <ApiErrorAlert area="register" error={error} />

          <div>
            <label
              htmlFor="register-fullname"
              className="block text-xs font-medium text-slate-700"
            >
              Nama Lengkap
            </label>
            <input
              id="register-fullname"
              type="text"
              required
              data-testid="register-fullname-input"
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              placeholder="Budi Santoso"
              className="mt-1 w-full rounded border border-slate-300 px-3 py-2 text-sm"
            />
          </div>

          <div>
            <label
              htmlFor="register-email"
              className="block text-xs font-medium text-slate-700"
            >
              Email
            </label>
            <input
              id="register-email"
              type="email"
              required
              data-testid="register-email-input"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="budi@nusabill.test"
              className="mt-1 w-full rounded border border-slate-300 px-3 py-2 text-sm"
            />
          </div>

          <div>
            <label
              htmlFor="register-password"
              className="block text-xs font-medium text-slate-700"
            >
              Password
            </label>
            <input
              id="register-password"
              type="password"
              required
              data-testid="register-password-input"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Minimal 8 karakter huruf & angka"
              className="mt-1 w-full rounded border border-slate-300 px-3 py-2 text-sm"
            />
          </div>

          <button
            type="submit"
            disabled={submitting}
            data-testid="register-submit-button"
            className="w-full rounded bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {submitting ? "Mendaftarkan..." : "Daftar Akun"}
          </button>
        </form>

        <p className="mt-4 text-center text-xs text-slate-600">
          Sudah punya akun?{" "}
          <Link
            href="/login"
            data-testid="register-login-link"
            className="font-semibold text-slate-900 underline"
          >
            Masuk di sini
          </Link>
        </p>
      </div>
    </main>
  );
}
