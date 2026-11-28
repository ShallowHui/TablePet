export interface Vec2 {
  x: number;
  y: number;
}

/**
 * Column-major 3x3 2D affine matrix compatible with GLSL mat3 uniforms:
 * [ m0 m3 m6 ]   [ a  c  tx ]
 * [ m1 m4 m7 ] = [ b  d  ty ]
 * [ m2 m5 m8 ]   [ 0  0  1  ]
 */
export type Mat3 = Float32Array;

export function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** C1-continuous Hermite smoothstep interpolation on [edge0, edge1]. */
export function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge0 === edge1) return x < edge0 ? 0 : 1;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Frame-rate independent exponential smoothing toward target b. */
export function damp(current: number, target: number, lambda: number, dt: number): number {
  if (dt <= 0) return current;
  return target + (current - target) * Math.exp(-lambda * dt);
}

export function createMat3(): Mat3 {
  const m = new Float32Array(9);
  m[0] = 1;
  m[4] = 1;
  m[8] = 1;
  return m;
}

export function identityMat3(out: Mat3 = createMat3()): Mat3 {
  out[0] = 1;
  out[1] = 0;
  out[2] = 0;
  out[3] = 0;
  out[4] = 1;
  out[5] = 0;
  out[6] = 0;
  out[7] = 0;
  out[8] = 1;
  return out;
}

export function fromTRS(
  tx: number,
  ty: number,
  angleRad: number,
  sx = 1,
  sy = 1,
  out: Mat3 = createMat3(),
): Mat3 {
  const c = Math.cos(angleRad);
  const s = Math.sin(angleRad);
  out[0] = c * sx;
  out[1] = s * sx;
  out[2] = 0;
  out[3] = -s * sy;
  out[4] = c * sy;
  out[5] = 0;
  out[6] = tx;
  out[7] = ty;
  out[8] = 1;
  return out;
}

export function multiplyMat3(a: Mat3, b: Mat3, out: Mat3 = createMat3()): Mat3 {
  const a00 = a[0]!;
  const a10 = a[1]!;
  const a01 = a[3]!;
  const a11 = a[4]!;
  const a02 = a[6]!;
  const a12 = a[7]!;

  const b00 = b[0]!;
  const b10 = b[1]!;
  const b01 = b[3]!;
  const b11 = b[4]!;
  const b02 = b[6]!;
  const b12 = b[7]!;

  out[0] = a00 * b00 + a01 * b10;
  out[1] = a10 * b00 + a11 * b10;
  out[2] = 0;
  out[3] = a00 * b01 + a01 * b11;
  out[4] = a10 * b01 + a11 * b11;
  out[5] = 0;
  out[6] = a00 * b02 + a01 * b12 + a02;
  out[7] = a10 * b02 + a11 * b12 + a12;
  out[8] = 1;
  return out;
}

export function invertAffineMat3(m: Mat3, out: Mat3 = createMat3()): Mat3 | null {
  const a = m[0]!;
  const b = m[1]!;
  const c = m[3]!;
  const d = m[4]!;
  const tx = m[6]!;
  const ty = m[7]!;
  const det = a * d - b * c;
  if (Math.abs(det) < 1e-8) return null;

  const invDet = 1 / det;
  out[0] = d * invDet;
  out[1] = -b * invDet;
  out[2] = 0;
  out[3] = -c * invDet;
  out[4] = a * invDet;
  out[5] = 0;
  out[6] = (c * ty - d * tx) * invDet;
  out[7] = (b * tx - a * ty) * invDet;
  out[8] = 1;
  return out;
}

export function transformPoint(m: Mat3, x: number, y: number): Vec2 {
  return {
    x: m[0]! * x + m[3]! * y + m[6]!,
    y: m[1]! * x + m[4]! * y + m[7]!,
  };
}
