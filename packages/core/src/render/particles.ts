import type { Particle, ParticleKind } from './types.ts';

export class ParticleSystem {
  readonly particles: Particle[] = [];
  private readonly maxParticles: number;

  constructor(maxParticles = 32) {
    this.maxParticles = maxParticles;
  }

  spawn(kind: ParticleKind, x: number, y: number, random: () => number = Math.random): void {
    if (this.particles.length >= this.maxParticles) {
      this.particles.shift();
    }

    if (kind === 'heart') {
      this.particles.push({
        kind,
        x: x + (random() - 0.5) * 34,
        y: y + (random() - 0.5) * 14,
        vx: (random() - 0.5) * 26,
        vy: -(48 + random() * 28),
        age: 0,
        life: 1.05 + random() * 0.35,
        size: 16 + random() * 8,
        phase: random() * Math.PI * 2,
      });
    } else {
      this.particles.push({
        kind: 'zzz',
        x: x + (random() - 0.5) * 10,
        y,
        vx: 14 + random() * 10,
        vy: -(24 + random() * 12),
        age: 0,
        life: 2.1 + random() * 0.4,
        size: 16 + random() * 6,
        phase: random() * Math.PI * 2,
      });
    }
  }

  update(dt: number): void {
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i]!;
      p.age += dt;
      if (p.age >= p.life) {
        this.particles.splice(i, 1);
        continue;
      }
      const sway = Math.sin(p.age * 4.5 + p.phase) * (p.kind === 'heart' ? 14 : 8);
      p.x += (p.vx + sway) * dt;
      p.y += p.vy * dt;
      if (p.kind === 'heart') {
        p.vy *= Math.exp(-1.1 * dt);
      }
    }
  }

  clear(): void {
    this.particles.length = 0;
  }
}

/**
 * Generates a compact 128x64 procedural sprite sheet (left 64x64 = pink heart,
 * right 64x64 = soft Zzz bubble) so WebGL and Canvas2D share identical particle visuals.
 */
export function createParticleSpriteSheet(): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  // Left tile (0..64): soft cel-shaded pink heart
  ctx.save();
  ctx.translate(32, 34);
  ctx.beginPath();
  ctx.moveTo(0, 18);
  ctx.bezierCurveTo(-24, 2, -24, -18, -10, -18);
  ctx.bezierCurveTo(-3, -18, 0, -11, 0, -9);
  ctx.bezierCurveTo(0, -11, 3, -18, 10, -18);
  ctx.bezierCurveTo(24, -18, 24, 2, 0, 18);
  ctx.closePath();
  const grad = ctx.createLinearGradient(0, -18, 0, 18);
  grad.addColorStop(0, '#ff94b8');
  grad.addColorStop(1, '#ff5c8a');
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.lineWidth = 2.5;
  ctx.strokeStyle = '#ffffff';
  ctx.stroke();
  ctx.fillStyle = 'rgba(255,255,255,0.65)';
  ctx.beginPath();
  ctx.ellipse(-8, -9, 4.5, 2.5, -0.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // Right tile (64..128): sleepy Zzz glyph
  ctx.save();
  ctx.translate(96, 36);
  ctx.font = 'bold 34px system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineWidth = 5;
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.92)';
  ctx.strokeText('Z', 0, 0);
  ctx.fillStyle = '#60a5fa';
  ctx.fillText('Z', 0, 0);
  ctx.restore();

  return canvas;
}

/**
 * Generates a soft radial elliptical shadow sprite (128x32) for WebGL ground shadow rendering.
 */
export function createShadowSprite(): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 32;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.save();
  ctx.translate(64, 16);
  ctx.scale(1, 0.25);
  const grad = ctx.createRadialGradient(0, 0, 6, 0, 0, 60);
  grad.addColorStop(0, 'rgba(30, 41, 78, 0.30)');
  grad.addColorStop(0.6, 'rgba(30, 41, 78, 0.14)');
  grad.addColorStop(1, 'rgba(30, 41, 78, 0.0)');
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(0, 0, 60, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
  return canvas;
}
