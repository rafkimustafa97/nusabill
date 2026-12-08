export default function HomePage() {
  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col items-center justify-center p-6 text-center">
      <h1
        data-testid="home-title-heading"
        className="text-3xl font-bold tracking-tight"
      >
        NusaBill
      </h1>
      <p
        data-testid="home-status-text"
        className="mt-3 text-sm text-slate-600"
      >
        Fase 0: Fondasi monorepo siap. Fitur UI akan dibangun di Fase 12.
      </p>
    </main>
  );
}
