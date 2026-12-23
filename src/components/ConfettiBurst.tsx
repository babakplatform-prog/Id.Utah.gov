import React, { useEffect, useRef } from 'react';

interface ConfettiBurstProps {
  /** Monotonically changing trigger (increment on each completed batch send). */
  triggerKey: number | string | null;
  /** Total confetti pieces emitted per celebration burst. */
  particleCount?: number;
}

interface ConfettiParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  width: number;
  height: number;
  color: string;
  rotation: number;
  rotationSpeed: number;
  tiltAngle: number;
  tiltSpeed: number;
  opacity: number;
  shape: 'rect' | 'ribbon' | 'circle';
  gravity: number;
  drag: number;
}

const CONFETTI_COLORS = [
  '#16A34A', // emerald
  '#34D399', // mint
  '#2563EB', // clear blue
  '#0EA5E9', // sky
  '#C8A24A', // refined gold
  '#F59E0B', // warm amber
  '#6366F1', // soft indigo
];

const BURST_DURATION_MS = 2700;

export const ConfettiBurst: React.FC<ConfettiBurstProps> = ({
  triggerKey,
  particleCount = 110,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const lastFiredKeyRef = useRef<number | string | null>(null);

  useEffect(() => {
    if (!triggerKey || triggerKey === lastFiredKeyRef.current) return;
    lastFiredKeyRef.current = triggerKey;

    if (typeof window === 'undefined') return;
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      return;
    }

    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    let width = window.innerWidth;
    let height = window.innerHeight;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    const resize = () => {
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();

    const particles: ConfettiParticle[] = [];
    const shapes: ConfettiParticle['shape'][] = ['rect', 'ribbon', 'circle'];

    const spawnFrom = (
      originX: number,
      originY: number,
      baseAngleRad: number,
      spreadRad: number,
      count: number,
      minSpeed: number,
      maxSpeed: number
    ) => {
      for (let i = 0; i < count; i++) {
        const angle = baseAngleRad + (Math.random() - 0.5) * spreadRad;
        const speed = minSpeed + Math.random() * (maxSpeed - minSpeed);
        const shape = shapes[i % shapes.length === 2 && Math.random() > 0.3 ? 0 : i % shapes.length];
        particles.push({
          x: originX + (Math.random() - 0.5) * 18,
          y: originY + (Math.random() - 0.5) * 12,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed,
          width: shape === 'ribbon' ? 5 + Math.random() * 4 : 7 + Math.random() * 5,
          height: shape === 'ribbon' ? 12 + Math.random() * 6 : 5 + Math.random() * 4,
          color: CONFETTI_COLORS[Math.floor(Math.random() * CONFETTI_COLORS.length)],
          rotation: Math.random() * Math.PI * 2,
          rotationSpeed: (Math.random() - 0.5) * 0.24,
          tiltAngle: Math.random() * Math.PI * 2,
          tiltSpeed: 0.08 + Math.random() * 0.14,
          opacity: 1,
          shape,
          gravity: 0.2 + Math.random() * 0.11,
          drag: 0.982 + Math.random() * 0.008,
        });
      }
    };

    const sideCount = Math.round(particleCount * 0.34);
    const centerCount = Math.max(20, particleCount - sideCount * 2);

    // Left cannon angled inward & up
    spawnFrom(width * 0.14, height * 0.62, -Math.PI * 0.36, Math.PI * 0.3, sideCount, 9, 17);
    // Right cannon angled inward & up
    spawnFrom(width * 0.86, height * 0.62, -Math.PI * 0.64, Math.PI * 0.3, sideCount, 9, 17);
    // Center crown burst
    spawnFrom(width * 0.5, height * 0.34, -Math.PI * 0.5, Math.PI * 0.72, centerCount, 5.5, 13.5);

    const startTime = performance.now();

    const frame = (now: number) => {
      const elapsed = now - startTime;
      ctx.clearRect(0, 0, width, height);

      const fadeProgress = Math.max(0, (elapsed - (BURST_DURATION_MS - 850)) / 850);
      let alive = 0;

      for (let i = 0; i < particles.length; i++) {
        const p = particles[i];
        p.vx *= p.drag;
        p.vy = p.vy * p.drag + p.gravity;
        p.x += p.vx + Math.sin(p.tiltAngle) * 0.9;
        p.y += p.vy;
        p.rotation += p.rotationSpeed;
        p.tiltAngle += p.tiltSpeed;
        p.opacity = Math.max(0, 1 - fadeProgress);

        if (p.opacity <= 0.01 || p.y > height + 40) continue;
        alive++;

        const scaleX = Math.max(0.25, Math.abs(Math.cos(p.tiltAngle)));
        ctx.save();
        ctx.globalAlpha = p.opacity;
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rotation);
        ctx.fillStyle = p.color;

        if (p.shape === 'circle') {
          ctx.beginPath();
          ctx.arc(0, 0, p.width * 0.38, 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.scale(scaleX, 1);
          ctx.fillRect(-p.width / 2, -p.height / 2, p.width, p.height);
        }
        ctx.restore();
      }

      if (alive > 0 && elapsed < BURST_DURATION_MS + 300) {
        rafId = window.requestAnimationFrame(frame);
      } else {
        ctx.clearRect(0, 0, width, height);
      }
    };

    window.addEventListener('resize', resize);
    rafId = window.requestAnimationFrame(frame);

    return () => {
      window.removeEventListener('resize', resize);
      if (rafId) window.cancelAnimationFrame(rafId);
      ctx.clearRect(0, 0, width, height);
    };
  }, [triggerKey, particleCount]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="fixed inset-0 z-[70] pointer-events-none w-full h-full"
    />
  );
};
