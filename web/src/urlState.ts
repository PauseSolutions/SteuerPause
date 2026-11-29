import { useCallback } from 'react';
import { useSearchParams } from 'react-router';

/**
 * Zustand in der Adresse: Der Wert steht als `?name=wert` in der URL (Standardwert wird weggelassen),
 * überlebt dadurch Neuladen und lässt sich als Link verschicken. Mit `replace` entsteht kein neuer Verlaufseintrag.
 */
export function useUrlParam(name: string, def: string, opts: { replace?: boolean } = {}): [string, (v: string) => void] {
  const [params, setParams] = useSearchParams();
  const value = params.get(name) ?? def;
  const replace = opts.replace ?? true;
  const set = useCallback(
    (v: string) => {
      // Basis ist immer die aktuelle Adresse (nicht der letzte Render): mehrere Änderungen kurz hintereinander überschreiben sich so nicht
      const n = new URLSearchParams(window.location.search);
      if (v === def || v === '') n.delete(name); else n.set(name, v);
      setParams(n, { replace });
    },
    [setParams, name, def, replace],
  );
  return [value, set];
}

/** Zahl in der Adresse (z. B. Jahr) */
export function useUrlNumber(name: string, def: number, opts: { replace?: boolean } = {}): [number, (v: number) => void] {
  const [raw, setRaw] = useUrlParam(name, String(def), opts);
  const n = Number(raw);
  return [Number.isFinite(n) && n > 0 ? n : def, (v: number) => setRaw(String(v))];
}
