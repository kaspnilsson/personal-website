import encrypted from './catalog.encrypted.json';
import { masterSecret } from '../auth.mjs';
import { decryptHouses } from './runtime.mjs';

type HouseSnapshot = {
  exportedAt: string;
  listings: Array<{ id: string; [key: string]: unknown }>;
  profile: Record<string, unknown>;
  meta: Record<string, unknown>;
};
let cached: HouseSnapshot | null = null;
export function houseSnapshot(): HouseSnapshot {
  cached ??= decryptHouses(encrypted, masterSecret()) as HouseSnapshot;
  return cached!;
}
