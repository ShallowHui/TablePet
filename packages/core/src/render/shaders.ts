/**
 * Shared GLSL ES 1.00 shaders compatible with both WebGL2 and WebGL1 (Decision D6).
 * Skinning supports up to 16 2D affine mat3 bones with 4 weights per vertex.
 */
export const SKINNED_VERTEX_SHADER = `
precision mediump float;

attribute vec2 a_pos;
attribute vec2 a_uv;
attribute vec4 a_boneIndices;
attribute vec4 a_boneWeights;

uniform mat3 u_bones[16];
uniform mat3 u_modelToViewport;
uniform vec2 u_viewportSize;

varying vec2 v_uv;

mat3 getBoneMatrix(float idx) {
  int i = int(idx + 0.5);
  if (i == 0) return u_bones[0];
  if (i == 1) return u_bones[1];
  if (i == 2) return u_bones[2];
  if (i == 3) return u_bones[3];
  if (i == 4) return u_bones[4];
  if (i == 5) return u_bones[5];
  if (i == 6) return u_bones[6];
  if (i == 7) return u_bones[7];
  if (i == 8) return u_bones[8];
  if (i == 9) return u_bones[9];
  if (i == 10) return u_bones[10];
  if (i == 11) return u_bones[11];
  if (i == 12) return u_bones[12];
  if (i == 13) return u_bones[13];
  if (i == 14) return u_bones[14];
  return u_bones[15];
}

void main() {
  vec3 p = vec3(a_pos, 1.0);
  vec2 skinned = vec2(0.0);

  if (a_boneWeights.x > 0.0) {
    skinned += (getBoneMatrix(a_boneIndices.x) * p).xy * a_boneWeights.x;
  }
  if (a_boneWeights.y > 0.0) {
    skinned += (getBoneMatrix(a_boneIndices.y) * p).xy * a_boneWeights.y;
  }
  if (a_boneWeights.z > 0.0) {
    skinned += (getBoneMatrix(a_boneIndices.z) * p).xy * a_boneWeights.z;
  }
  if (a_boneWeights.w > 0.0) {
    skinned += (getBoneMatrix(a_boneIndices.w) * p).xy * a_boneWeights.w;
  }

  vec2 vp = (u_modelToViewport * vec3(skinned, 1.0)).xy;
  vec2 clip = vec2(
    (vp.x / u_viewportSize.x) * 2.0 - 1.0,
    1.0 - (vp.y / u_viewportSize.y) * 2.0
  );
  gl_Position = vec4(clip, 0.0, 1.0);
  v_uv = a_uv;
}
`;

export const TEXTURED_FRAGMENT_SHADER = `
precision mediump float;

uniform sampler2D u_tex;
uniform float u_alpha;

varying vec2 v_uv;

void main() {
  vec4 color = texture2D(u_tex, v_uv);
  // Texture is uploaded strictly premultiplied; clamp rgb <= a defensively before scaling by u_alpha
  vec4 safePremul = vec4(min(color.rgb, vec3(color.a)), color.a);
  gl_FragColor = safePremul * u_alpha;
}
`;

export const SPRITE_VERTEX_SHADER = `
precision mediump float;

attribute vec2 a_pos;
attribute vec2 a_uv;

uniform vec2 u_viewportSize;

varying vec2 v_uv;

void main() {
  vec2 clip = vec2(
    (a_pos.x / u_viewportSize.x) * 2.0 - 1.0,
    1.0 - (a_pos.y / u_viewportSize.y) * 2.0
  );
  gl_Position = vec4(clip, 0.0, 1.0);
  v_uv = a_uv;
}
`;
