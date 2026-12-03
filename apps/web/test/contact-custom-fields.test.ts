import { afterEach, expect, it, vi } from 'vitest';
import { bookingClient } from '../src/features/booking/api/client';
import { formsClient } from '../src/features/forms/api/client';

afterEach(() => vi.unstubAllGlobals());

it.each([
  ['forms', formsClient],
  ['booking', bookingClient],
])('%s loads the contact custom fields from the path the API serves', async (_name, client) => {
  const fetchMock = vi.fn<typeof fetch>(async () => Response.json({ data: [] }));
  vi.stubGlobal('fetch', fetchMock);
  await client('acme').crm.customFields();
  expect(String(fetchMock.mock.calls[0]?.[0])).toBe('/api/v2/t/acme/customFields/contacts');
});
