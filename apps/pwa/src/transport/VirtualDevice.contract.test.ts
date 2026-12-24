import contract from '@aulabot/schema/contract/protocol.json';
import { describe, expect, it } from 'vitest';
import { createVirtualDevice } from './VirtualDevice';

type ContractRequest = Record<string, unknown>;

interface ContractCase {
  name: string;
  steps?: Array<{ as?: string; request: ContractRequest }>;
  request: ContractRequest;
  expect: Record<string, unknown>;
}

const cases: ContractCase[] = contract.cases;

function resolveRequest(request: ContractRequest): ContractRequest {
  return Object.fromEntries(Object.entries(request).map(([key, value]) =>
    [key, value === '$config' ? contract.config : value]));
}

async function send(device: ReturnType<typeof createVirtualDevice>, request: ContractRequest) {
  const reply = await device(JSON.stringify(resolveRequest(request)));
  const lines = Array.isArray(reply) ? reply : [reply];
  const response = lines.map((line) => JSON.parse(line) as Record<string, unknown>)
    .find((message) => !('event' in message));
  if (!response) throw new Error('La placa virtual no respondió.');
  return response;
}

describe('VirtualDevice cumple el contrato del firmware', () => {
  it('conoce todos los comandos del catálogo', async () => {
    for (const cmd of Object.keys(contract.commands)) {
      const response = await send(createVirtualDevice(), { cmd });
      expect(response.error, cmd).not.toBe('unknown_cmd');
    }
  });

  for (const testCase of cases) {
    it(testCase.name, async () => {
      const device = createVirtualDevice();
      for (const step of testCase.steps ?? []) {
        if (step.as === 'other') {
          device.occupyControl('other');
          continue;
        }
        await send(device, step.request);
      }

      expect(await send(device, testCase.request)).toMatchObject(testCase.expect);
    });
  }
});
