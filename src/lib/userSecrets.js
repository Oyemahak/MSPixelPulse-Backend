// src/lib/userSecrets.js
//
// One deny list for every API response that returns a user record (self
// profile, auth, admin, peers). With the Google provider, User.findById and
// findByIdAndUpdate return the raw Users-tab row, which includes the bcrypt
// passwordHash, so presenters must strip secrets explicitly.

// Fields that are always secret.
export const SECRET_USER_FIELDS = Object.freeze([
  'password',
  'passwordHash',
  'resetToken',
  'resetTokenHash',
  'resetPasswordToken',
  'resetPasswordExpires',
  'verificationToken',
  'refreshToken',
  'authSecret',
  'mfaSecret',
  'totpSecret',
]);

// Any other key that looks like a credential (…Hash, …Secret, …Token, OTP/MFA
// codes). passwordChangedAt and authVersion are not secrets and are kept.
const SECRET_KEY_PATTERN = /(hash|secret|token|otp|mfa|totp)/i;

export function isSecretUserField(key) {
  return SECRET_USER_FIELDS.includes(key) || SECRET_KEY_PATTERN.test(String(key));
}

/** Removes secret fields in place and returns the same object. */
export function stripUserSecrets(value) {
  if (!value || typeof value !== 'object') return value;
  for (const key of Object.keys(value)) {
    if (isSecretUserField(key)) delete value[key];
  }
  return value;
}

/** Plain copy of a user record (document or object) without secrets. */
export function safeUserRecord(user) {
  if (!user) return user;
  const value =
    typeof user.toObject === 'function'
      ? user.toObject()
      : { ...user };
  return stripUserSecrets(value);
}
