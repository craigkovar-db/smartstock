import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DATA_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../data');
const CONFIG_PATH = path.join(DATA_DIR, 'config.json');

export const DEFAULT_CONFIG = {
  profile: '',
  host: '',
  rtWarehouseId: '',
  serverlessWarehouseId: '',
  catalog: '',
  schema: '',
};

const ID_RE = /^[A-Za-z0-9-]*$/;
const PROFILE_RE = /^[A-Za-z0-9._@:-]*$/;

export function normalizeHost(host) {
  if (!host) return '';
  let h = host.trim();
  if (!/^https?:\/\//i.test(h)) h = `https://${h}`;
  const url = new URL(h);
  if (url.protocol !== 'https:') throw new Error('Workspace host must use https');
  return url.origin;
}

export function validateConfig(input) {
  const cfg = { ...DEFAULT_CONFIG };
  for (const key of Object.keys(DEFAULT_CONFIG)) {
    if (input[key] !== undefined) cfg[key] = String(input[key]).trim();
  }
  cfg.host = normalizeHost(cfg.host);
  if (!PROFILE_RE.test(cfg.profile)) throw new Error('Invalid profile name');
  if (!ID_RE.test(cfg.rtWarehouseId)) throw new Error('Invalid RT warehouse id');
  if (!ID_RE.test(cfg.serverlessWarehouseId)) throw new Error('Invalid serverless warehouse id');
  return cfg;
}

export async function loadConfig() {
  try {
    const raw = await fs.readFile(CONFIG_PATH, 'utf8');
    return { ...DEFAULT_CONFIG, ...JSON.parse(raw) };
  } catch (err) {
    if (err.code === 'ENOENT') return { ...DEFAULT_CONFIG };
    throw err;
  }
}

export async function saveConfig(cfg) {
  await fs.mkdir(DATA_DIR, { recursive: true });
  await fs.writeFile(CONFIG_PATH, JSON.stringify(cfg, null, 2));
  return cfg;
}
