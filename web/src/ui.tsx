import { useMutation, useQueryClient, type QueryKey } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { api } from './api';

export function Card({ title, children, actions }: { title?: string; children: ReactNode; actions?: ReactNode }) {
  return (
    <section className="card">
      {(title || actions) && (
        <header className="card-head">
          <h2>{title}</h2>
          {actions}
        </header>
      )}
      {children}
    </section>
  );
}

export const Field = ({ label, children }: { label: string; children: ReactNode }) => (
  <label className="field">
    <span>{label}</span>
    {children}
  </label>
);

export const ErrorMsg = ({ error }: { error: unknown }) =>
  error ? <p className="error" role="alert">{(error as Error).message}</p> : null;

/** Mutation, die nach Erfolg die genannten Query-Keys neu lädt */
export function useApiMutation<V = void>(fn: (v: V) => Promise<unknown>, invalidate: QueryKey[], onDone?: () => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: async () => {
      await Promise.all(invalidate.map((queryKey) => qc.invalidateQueries({ queryKey })));
      onDone?.();
    },
  });
}

export const post = (path: string, body?: unknown) => api(path, { method: 'POST', body: body ?? {} });

export function formData(e: React.FormEvent<HTMLFormElement>) {
  e.preventDefault();
  return Object.fromEntries(new FormData(e.currentTarget).entries()) as Record<string, string>;
}
