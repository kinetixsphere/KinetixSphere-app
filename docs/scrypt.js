/* scrypt (RFC 7914) in plain JavaScript + WebCrypto PBKDF2. Phones have no built-in scrypt; the team key needs it. */
(function (g) {
  'use strict';
  const R = (a, b) => (a << b) | (a >>> (32 - b));
  function salsa8(B, x) {
    x.set(B);
    for (let i = 0; i < 8; i += 2) {
      x[4] ^= R(x[0] + x[12] | 0, 7); x[8] ^= R(x[4] + x[0] | 0, 9); x[12] ^= R(x[8] + x[4] | 0, 13); x[0] ^= R(x[12] + x[8] | 0, 18);
      x[9] ^= R(x[5] + x[1] | 0, 7); x[13] ^= R(x[9] + x[5] | 0, 9); x[1] ^= R(x[13] + x[9] | 0, 13); x[5] ^= R(x[1] + x[13] | 0, 18);
      x[14] ^= R(x[10] + x[6] | 0, 7); x[2] ^= R(x[14] + x[10] | 0, 9); x[6] ^= R(x[2] + x[14] | 0, 13); x[10] ^= R(x[6] + x[2] | 0, 18);
      x[3] ^= R(x[15] + x[11] | 0, 7); x[7] ^= R(x[3] + x[15] | 0, 9); x[11] ^= R(x[7] + x[3] | 0, 13); x[15] ^= R(x[11] + x[7] | 0, 18);
      x[1] ^= R(x[0] + x[3] | 0, 7); x[2] ^= R(x[1] + x[0] | 0, 9); x[3] ^= R(x[2] + x[1] | 0, 13); x[0] ^= R(x[3] + x[2] | 0, 18);
      x[6] ^= R(x[5] + x[4] | 0, 7); x[7] ^= R(x[6] + x[5] | 0, 9); x[4] ^= R(x[7] + x[6] | 0, 13); x[5] ^= R(x[4] + x[7] | 0, 18);
      x[11] ^= R(x[10] + x[9] | 0, 7); x[8] ^= R(x[11] + x[10] | 0, 9); x[9] ^= R(x[8] + x[11] | 0, 13); x[10] ^= R(x[9] + x[8] | 0, 18);
      x[12] ^= R(x[15] + x[14] | 0, 7); x[13] ^= R(x[12] + x[15] | 0, 9); x[14] ^= R(x[13] + x[12] | 0, 13); x[15] ^= R(x[14] + x[13] | 0, 18);
    }
    for (let i = 0; i < 16; i++) B[i] = (B[i] + x[i]) | 0;
  }
  function blockMix(B, Y, r, X, T) {
    for (let i = 0; i < 16; i++) X[i] = B[(2 * r - 1) * 16 + i];
    for (let i = 0; i < 2 * r; i++) {
      for (let k = 0; k < 16; k++) X[k] ^= B[i * 16 + k];
      salsa8(X, T);
      const d = (i & 1 ? r + (i >> 1) : i >> 1) * 16;
      for (let k = 0; k < 16; k++) Y[d + k] = X[k];
    }
    B.set(Y);
  }
  async function pbkdf2(pass, salt, len) {
    const k = await crypto.subtle.importKey('raw', pass, 'PBKDF2', false, ['deriveBits']);
    return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 1 }, k, len * 8));
  }
  async function scrypt(pass, salt, N, r, p, dkLen, onProgress) {
    const B = await pbkdf2(pass, salt, p * 128 * r);
    const words = 32 * r, V = new Int32Array(words * N), X = new Int32Array(words), Y = new Int32Array(words), T1 = new Int32Array(16), T2 = new Int32Array(16);
    for (let pi = 0; pi < p; pi++) {
      const chunk = new Int32Array(B.buffer.slice(B.byteOffset + pi * 128 * r, B.byteOffset + (pi + 1) * 128 * r));
      X.set(chunk);
      for (let i = 0; i < N; i++) {
        V.set(X, i * words); blockMix(X, Y, r, T1, T2);
        if ((i & 1023) === 1023) { if (onProgress) onProgress(i / (2 * N)); await new Promise((res) => setTimeout(res, 0)); }
      }
      for (let i = 0; i < N; i++) {
        const j = X[(2 * r - 1) * 16] & (N - 1), o = j * words;
        for (let k = 0; k < words; k++) X[k] ^= V[o + k];
        blockMix(X, Y, r, T1, T2);
        if ((i & 1023) === 1023) { if (onProgress) onProgress(0.5 + i / (2 * N)); await new Promise((res) => setTimeout(res, 0)); }
      }
      B.set(new Uint8Array(X.buffer, X.byteOffset, words * 4), pi * 128 * r);
    }
    return pbkdf2(pass, B, dkLen);
  }
  g.ksScrypt = scrypt;
})(typeof window !== 'undefined' ? window : globalThis);
