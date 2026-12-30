import fs from 'node:fs';
import path from 'node:path';

/**
 * Load key=value pairs from root `.env` if present, without overwriting explicit OS env vars.
 */
function loadRootDotEnv(): Record<string, string> {
  const envPath = path.resolve(__dirname, '..', '..', '..', '.env');
  const parsed: Record<string, string> = {};
  if (!fs.existsSync(envPath)) {
    return parsed;
  }

  const content = fs.readFileSync(envPath, 'utf-8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) {
      continue;
    }
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) {
      continue;
    }
    const key = line.slice(0, eqIdx).trim();
    let value = line.slice(eqIdx + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    parsed[key] = value;
  }
  return parsed;
}

const dotEnv = loadRootDotEnv();

function readEnv(key: string, fallback: string): string {
  const fromProcess = process.env[key];
  if (fromProcess !== undefined && fromProcess.trim() !== '') {
    return fromProcess.trim();
  }
  const fromFile = dotEnv[key];
  if (fromFile !== undefined && fromFile.trim() !== '') {
    return fromFile.trim();
  }
  return fallback;
}

export const TEST_ENV = {
  apiBaseUrl: readEnv(
    'API_BASE_URL',
    `http://localhost:${readEnv('BACKEND_PORT', '8000')}`,
  ),
  bffBaseUrl: readEnv(
    'BFF_BASE_URL',
    `http://localhost:${readEnv('FRONTEND_PORT', '3000')}`,
  ),
  testSecret: readEnv('TEST_SECRET', 'change-me-local-test-secret'),
  webhookSecret: readEnv('WEBHOOK_SECRET', 'change-me-local-webhook-secret'),
  defaultPassword: 'Password123',
  baselineEmails: {
    admin: 'admin@nusabill.test',
    cs: 'cs@nusabill.test',
    customer: 'customer@nusabill.test',
  },
} as const;
