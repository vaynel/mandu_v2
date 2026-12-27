import { type APIRequestContext, expect } from '@playwright/test';
import { write } from './http.js';

interface Notice {
  id: string;
  title: string;
  taskId: string;
  kind: string;
}

export async function notices(who: { context: APIRequestContext }): Promise<Notice[]> {
  const response = await who.context.get('/api/v1/notifications');
  expect(response.status()).toBe(200);
  const { count, items } = await response.json();
  expect(await (await who.context.get('/api/v1/notifications/count')).json()).toEqual({ count });
  expect(count).toBe(items.length);
  return items;
}

export const markRead = (who: { context: APIRequestContext }, id: string, operationId?: string) =>
  write(who.context, `/api/v1/notifications/${id}/read`, {}, operationId ? { operationId } : {});
