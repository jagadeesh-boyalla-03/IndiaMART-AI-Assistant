/**
 * Small input validators. Each throws an error with statusCode 400 on bad input.
 */

function badRequest(message) {
  const err = new Error(message);
  err.statusCode = 400;
  return err;
}

function requireString(value, name, { min = 1, max = 2000 } = {}) {
  if (typeof value !== 'string') throw badRequest(`${name} is required`);
  const v = value.trim();
  if (v.length < min) throw badRequest(`${name} is required`);
  if (v.length > max) throw badRequest(`${name} must be at most ${max} characters`);
  return v;
}

function optionalString(value, name, opts = {}) {
  if (value === undefined || value === null || value === '') return '';
  return requireString(String(value), name, opts);
}

function requirePositiveInt(value, name, { max = 100000000 } = {}) {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0 || n > max) throw badRequest(`${name} must be a whole number above 0`);
  return n;
}

function requirePositiveNumber(value, name, { max = 1e12 } = {}) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0 || n > max) throw badRequest(`${name} must be a number above 0`);
  return Math.round(n * 100) / 100;
}

function requireEmail(value, name = 'email') {
  const v = requireString(value, name, { max: 255 });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v)) throw badRequest(`${name} is not a valid email address`);
  return v;
}

function requirePhone(value, name = 'phone') {
  const digits = String(value || '').replace(/\D/g, '');
  const ten = digits.length === 12 && digits.startsWith('91') ? digits.slice(2) : digits;
  if (!/^[6-9]\d{9}$/.test(ten)) throw badRequest(`${name} must be a 10-digit Indian mobile number`);
  return ten;
}

function requireOneOf(value, name, allowed) {
  if (!allowed.includes(value)) throw badRequest(`${name} must be one of: ${allowed.join(', ')}`);
  return value;
}

function requireId(value, name = 'id') {
  return requirePositiveInt(value, name, { max: 2147483647 });
}

module.exports = {
  badRequest,
  requireString,
  optionalString,
  requirePositiveInt,
  requirePositiveNumber,
  requireEmail,
  requirePhone,
  requireOneOf,
  requireId,
};
