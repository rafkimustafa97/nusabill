"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "@/components/AuthProvider";
import { LoadingState } from "@/components/Feedback";
import { getDefaultHomeForRole } from "@/lib/format";

export default function HomePage() {
  const { user, loading } = useAuth();
  const router = useRouter();

  useEffect(() => {
    if (!loading) {
      if (user) {
        router.replace(getDefaultHomeForRole(user.role));
      } else {
        router.replace("/login");
      }
    }
  }, [user, loading, router]);

  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col items-center justify-center p-4">
      <LoadingState area="home" label="Memuat NusaBill..." />
    </main>
  );
}
