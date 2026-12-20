import bcrypt from 'bcryptjs';
import User from '../models/User.js';
import { HttpError } from '../utils/HttpError.js';

const bcryptRounds = 12;

function normalizeEmail(email) {
  return typeof email === 'string' ? email.trim().toLowerCase() : '';
}

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 254;
}

export function validateRegistrationInput(input) {
  const name = typeof input?.name === 'string' ? input.name.trim() : '';
  const email = normalizeEmail(input?.email);
  const password = typeof input?.password === 'string' ? input.password : '';

  if (name.length < 2 || name.length > 80) {
    throw new HttpError(400, 'Name must be between 2 and 80 characters.');
  }

  if (!isValidEmail(email)) {
    throw new HttpError(400, 'Enter a valid email address.');
  }

  if (password.length < 12 || Buffer.byteLength(password, 'utf8') > 72) {
    throw new HttpError(400, 'Password must be 12 or more characters and at most 72 bytes.');
  }

  return { name, email, password };
}

export function validateLoginInput(input) {
  const email = normalizeEmail(input?.email);
  const password = typeof input?.password === 'string' ? input.password : '';

  if (!isValidEmail(email) || password.length === 0 || Buffer.byteLength(password, 'utf8') > 72) {
    throw new HttpError(400, 'Enter a valid email address and password.');
  }

  return { email, password };
}

export async function registerUser(input) {
  const { name, email, password } = validateRegistrationInput(input);
  const passwordHash = await bcrypt.hash(password, bcryptRounds);
  const user = await User.create({ name, email, passwordHash });

  return {
    user: toPublicUser(user),
    id: user.id,
  };
}

export async function loginUser(input) {
  const { email, password } = validateLoginInput(input);
  const user = await User.findOne({ email }).select('+passwordHash');

  if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
    throw new HttpError(401, 'Email or password is incorrect.');
  }

  return {
    user: toPublicUser(user),
    id: user.id,
  };
}

export function toPublicUser(user) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    createdAt: user.createdAt,
  };
}
