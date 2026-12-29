/**
 * @file password.ts
 * Utilitas hashing dan verifikasi password pengguna menggunakan `bcryptjs`.
 *
 * Password tidak pernah disimpan dalam bentuk teks asli (plaintext) di database.
 * Algoritma bcrypt menambahkan salt acak otomatis dan dapat diperlambat lewat
 * faktor biaya (`salt rounds`) agar tahan terhadap serangan tebak-tebakan (brute force).
 */
import bcrypt from "bcryptjs";

/** Faktor biaya bcrypt (2^10 iterasi): seimbang antara keamanan dan kecepatan login. */
const BCRYPT_SALT_ROUNDS = 10;

/**
 * Mengubah password plaintext menjadi hash bcrypt beserta salt acaknya.
 *
 * @param plain Password asli dari input pendaftaran atau penggantian password.
 * @returns Hash bcrypt yang aman disimpan ke kolom `password_hash`.
 */
export async function hashPassword(plain: string): Promise<string> {
  return bcrypt.hash(plain, BCRYPT_SALT_ROUNDS);
}

/**
 * Membandingkan password plaintext terhadap hash bcrypt yang tersimpan di database.
 *
 * @param plain Password asli yang dikirim pengguna saat login.
 * @param hash Hash bcrypt tersimpan milik akun terkait.
 * @returns `true` jika cocok, atau `false` jika salah maupun salah satu input kosong.
 */
export async function verifyPassword(
  plain: string,
  hash: string,
): Promise<boolean> {
  // Hindari proses hashing yang tidak perlu jika input atau hash bernilai kosong.
  if (!plain || !hash) {
    return false;
  }
  return bcrypt.compare(plain, hash);
}