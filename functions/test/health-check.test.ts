import { describe, expect, it } from 'vitest';
import { healthCheckHandler, type HealthCheckBody } from '../src/index';

/** A stand-in for the express response: no server, no emulator, no network. */
function recordingResponse(): {
  readonly statuses: number[];
  readonly bodies: HealthCheckBody[];
  status(code: number): unknown;
  json(body: HealthCheckBody): unknown;
} {
  const statuses: number[] = [];
  const bodies: HealthCheckBody[] = [];
  return {
    statuses,
    bodies,
    status(code) {
      statuses.push(code);
      return this;
    },
    json(body) {
      bodies.push(body);
      return this;
    },
  };
}

describe('healthCheckHandler', () => {
  it('answers 200', () => {
    const response = recordingResponse();
    healthCheckHandler(response);
    expect(response.statuses).toEqual([200]);
  });

  it('reports the service name and the package version', () => {
    const response = recordingResponse();
    healthCheckHandler(response);
    expect(response.bodies).toHaveLength(1);
    const [body] = response.bodies;
    expect(body?.ok).toBe(true);
    expect(body?.service).toBe('locapush-functions');
    // Whatever functions/package.json currently says, not a copy of it.
    expect(body?.version).toMatch(/^\d+\.\d+\.\d+/);
  });
});
