"use client";

import { Check } from "lucide-react";
import { useEffect, useState } from "react";

export function useSuccessToast() {
  const [notice, setNotice] = useState<{ message: string } | null>(null);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 1800);
    return () => window.clearTimeout(timer);
  }, [notice]);

  function show(message: string | null) {
    setNotice(message ? { message } : null);
  }

  return [notice?.message ?? null, show] as const;
}

export function SuccessToast({ message }: { message: string | null }) {
  return (
    <>
      <span className="sr-only" role="status" aria-atomic="true">
        {message}
      </span>
      {message && (
        <span className="success-toast" aria-hidden="true">
          <Check size={20} />
        </span>
      )}
    </>
  );
}
