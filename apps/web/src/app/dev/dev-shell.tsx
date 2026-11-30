export function DevShell({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <main
      style={{
        minHeight: '100vh',
        display: 'grid',
        placeItems: 'center',
        background: 'var(--color-mist)',
        padding: 24,
      }}
    >
      <section
        style={{
          width: '100%',
          maxWidth: 440,
          background: 'var(--color-paper)',
          border: '1px solid var(--color-line)',
          borderRadius: 16,
          padding: 28,
          color: 'var(--color-ink)',
        }}
      >
        <p
          style={{
            margin: 0,
            fontSize: 12,
            letterSpacing: 0.4,
            textTransform: 'uppercase',
            color: 'var(--color-muted)',
          }}
        >
          Simulated Stripe, development only
        </p>
        <h1 style={{ margin: '8px 0 16px', fontSize: 22 }}>{title}</h1>
        {children}
      </section>
    </main>
  );
}

export const buttonStyle = {
  width: '100%',
  padding: '12px 16px',
  borderRadius: 10,
  border: 0,
  background: 'var(--color-indigo)',
  color: '#fff',
  fontSize: 16,
  cursor: 'pointer',
} as const;
