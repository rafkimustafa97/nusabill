import fs from 'node:fs';
import path from 'node:path';

export const AUTH_DIR = path.resolve(__dirname, '..', '..', '.auth');

export const STORAGE_STATES = {
  customer: path.join(AUTH_DIR, 'customer.json'),
  cs: path.join(AUTH_DIR, 'cs.json'),
  admin: path.join(AUTH_DIR, 'admin.json'),
} as const;

export const PERSONAS_METADATA_PATH = path.join(AUTH_DIR, 'personas.json');

export interface E2ePersonasMetadata {
  customer: { id: string; email: string };
  cs: { id: string; email: string };
  admin: { id: string; email: string };
}

export function loadE2ePersonas(): E2ePersonasMetadata {
  const raw = fs.readFileSync(PERSONAS_METADATA_PATH, 'utf-8');
  return JSON.parse(raw) as E2ePersonasMetadata;
}
