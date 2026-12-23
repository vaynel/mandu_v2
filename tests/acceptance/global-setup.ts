import { migrate } from '@mandu/db';
import { migratorDb } from './env.js';

export default async function globalSetup(): Promise<void> {
  await migrate(migratorDb);
}
