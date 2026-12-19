import React, { useEffect, useRef, useState } from 'react';

interface AnimatedCounterProps {
  value: number;
  durationMs?: number;
  prefix?: string;
  suffix?: string;
  className?: string;
  highlightOnChange?: boolean;
}

function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export const AnimatedCounter: React.FC<AnimatedCounterProps> = ({
  value,
  durationMs = 480,
  prefix = '',
  suffix = '',
  className = '',
  highlightOnChange = true,
}) => {
  const safeTarget = Number.isFinite(value) ? Math.round(value) : 0;
  const [displayValue, setDisplayValue] = useState<number>(safeTarget);
  const [tickKey, setTickKey] = useState<number>(0);

  const currentRenderedRef = useRef<number>(safeTarget);
  const rafIdRef = useRef<number | null>(null);
  const isFirstRenderRef = useRef<boolean>(true);

  useEffect(() => {
    const startValue = currentRenderedRef.current;

    if (isFirstRenderRef.current) {
      isFirstRenderRef.current = false;
      currentRenderedRef.current = safeTarget;
      setDisplayValue(safeTarget);
      return;
    }

    if (startValue === safeTarget) {
      return;
    }

    if (highlightOnChange && !prefersReducedMotion()) {
      setTickKey((prev) => prev + 1);
    }

    if (prefersReducedMotion() || durationMs <= 0) {
      currentRenderedRef.current = safeTarget;
      setDisplayValue(safeTarget);
      return;
    }

    if (rafIdRef.current !== null) {
      cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }

    const startTime = performance.now();

    const step = (now: number) => {
      const elapsed = now - startTime;
      const progress = Math.min(1, elapsed / durationMs);
      const eased = easeOutCubic(progress);
      const nextValue = Math.round(startValue + (safeTarget - startValue) * eased);

      if (nextValue !== currentRenderedRef.current) {
        currentRenderedRef.current = nextValue;
        setDisplayValue(nextValue);
      }

      if (progress < 1) {
        rafIdRef.current = requestAnimationFrame(step);
      } else {
        currentRenderedRef.current = safeTarget;
        setDisplayValue(safeTarget);
        rafIdRef.current = null;
      }
    };

    rafIdRef.current = requestAnimationFrame(step);

    return () => {
      if (rafIdRef.current !== null) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
    };
  }, [safeTarget, durationMs, highlightOnChange]);

  return (
    <span
      key={highlightOnChange && tickKey > 0 ? tickKey : undefined}
      className={`inline-block tabular-nums ${tickKey > 0 && highlightOnChange ? 'wave-counter-tick' : ''} ${className}`.trim()}
    >
      {prefix}
      {displayValue.toLocaleString()}
      {suffix}
    </span>
  );
};
