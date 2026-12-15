"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { usePathname, useRouter } from "next/navigation";
import { sessionRequest } from "@/lib/api-client";
import type { UserProfile, UserRole } from "@/lib/types";
import { AppShell } from "./AppShell";
import { ForbiddenView, LoadingState } from "./Feedback";

interface AuthContextValue {
  user: UserProfile | null;
  loading: boolean;
  loggingOut: boolean;
  login: (email: string, password: string) => Promise<UserProfile>;
  logout: () => Promise<void>;
  reloadSession: () => Promise<UserProfile | null>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [loggingOut, setLoggingOut] = useState<boolean>(false);
  const pathname = usePathname();

  const reloadSession = useCallback(async (): Promise<UserProfile | null> => {
    try {
      const profile = await sessionRequest<UserProfile>("me", { method: "GET" });
      setUser(profile);
      setLoggingOut(false);
      return profile;
    } catch {
      setUser(null);
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reloadSession();
  }, [reloadSession]);

  // Clear intentional-logout flag once navigation reaches `/login` or `/register`
  useEffect(() => {
    if (pathname === "/login" || pathname === "/register") {
      setLoggingOut(false);
    }
  }, [pathname]);

  const login = useCallback(
    async (email: string, password: string): Promise<UserProfile> => {
      const res = await sessionRequest<{ user: UserProfile }>("login", {
        method: "POST",
        body: { email, password },
      });
      setLoggingOut(false);
      setUser(res.user);
      setLoading(false);
      return res.user;
    },
    []
  );

  const logout = useCallback(async (): Promise<void> => {
    setLoggingOut(true);
    try {
      await sessionRequest<{ message: string }>("logout", { method: "POST" });
    } finally {
      setUser(null);
      setLoading(false);
    }
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      loading,
      loggingOut,
      login,
      logout,
      reloadSession,
    }),
    [user, loading, loggingOut, login, logout, reloadSession]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used inside <AuthProvider>.");
  }
  return ctx;
}

/**
 * Guard a page by role:
 * - Intentional logout -> navigate cleanly to `/login` (never attach previous role's `?next=`)
 * - Unauthenticated direct access (`401`) -> navigate to `/login?next=<pathname>`
 * - Authenticated but wrong role (`403`) -> render `<ForbiddenView />` IN-PLACE (no silent redirect!)
 * - Authorized -> render `<AppShell>{children}</AppShell>`
 */
export function RoleGuard({
  allowedRoles,
  area,
  children,
}: {
  allowedRoles: UserRole[];
  area: string;
  children: React.ReactNode;
}) {
  const { user, loading, loggingOut } = useAuth();
  const router = useRouter();
  const pathname = usePathname();

  useEffect(() => {
    if (!loading && !user) {
      if (loggingOut) {
        router.replace("/login");
        return;
      }
      const encoded = encodeURIComponent(pathname || "/");
      router.replace(`/login?next=${encoded}`);
    }
  }, [loading, user, loggingOut, pathname, router]);

  if (loading) {
    return (
      <main className="mx-auto max-w-6xl p-4">
        <LoadingState area={area} label="Memverifikasi sesi pengguna..." />
      </main>
    );
  }

  if (!user) {
    return (
      <main className="mx-auto max-w-6xl p-4">
        <LoadingState area={area} label="Mengarahkan ke halaman login..." />
      </main>
    );
  }

  if (!allowedRoles.includes(user.role)) {
    return (
      <AppShell>
        <ForbiddenView currentRole={user.role} requiredRoles={allowedRoles} />
      </AppShell>
    );
  }

  return <AppShell>{children}</AppShell>;
}
