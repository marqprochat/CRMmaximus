"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { errorText } from "./_api";

/** Carrega uma leitura e descarta a resposta de uma geração antiga (troca de contato no meio). */
export function useLoad<T>(loader: () => Promise<T>, enabled = true) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const generation = useRef(0);
  const refresh = useCallback(async () => {
    const current = ++generation.current;
    if (!enabled) {
      setData(null);
      return;
    }
    setLoading(true);
    setError("");
    try {
      const value = await loader();
      if (current === generation.current) setData(value);
    } catch (e) {
      if (current === generation.current) {
        setError(errorText(e));
        setData(null);
      }
    } finally {
      if (current === generation.current) setLoading(false);
    }
  }, [loader, enabled]);
  useEffect(() => {
    const tracker = generation;
    let active = true;
    queueMicrotask(() => {
      if (active) void refresh();
    });
    return () => {
      active = false;
      tracker.current++;
    };
  }, [refresh]);
  return { data, error, loading, refresh };
}
