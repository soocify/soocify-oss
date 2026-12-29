import assert from 'node:assert/strict';
import { describe, it, afterEach } from 'node:test';
import {
  clearActiveServer,
  getApiUrl,
  getServer,
  getSocketUrl,
  isNativeApp,
  setActiveServer,
} from '@/lib/server';

describe('runtime server resolver (F1)', () => {
  afterEach(() => {
    clearActiveServer();
  });

  it('falls back to build-time/default endpoints when no override is set', () => {
    const server = getServer();
    assert.ok(server.apiUrl.startsWith('http'));
    assert.ok(server.socketUrl.startsWith('http'));
    assert.equal(getApiUrl(), server.apiUrl);
    assert.equal(getSocketUrl(), server.socketUrl);
    assert.equal(isNativeApp(), false);
  });

  it('switches active server endpoints at runtime and strips trailing slashes', () => {
    const next = setActiveServer({
      apiUrl: 'https://soocify.example.com/api/v1/',
    });
    assert.equal(next.apiUrl, 'https://soocify.example.com/api/v1');
    assert.equal(next.socketUrl, 'https://soocify.example.com');
    assert.equal(next.origin, 'https://soocify.example.com');
    assert.equal(getApiUrl(), 'https://soocify.example.com/api/v1');
    assert.equal(getSocketUrl(), 'https://soocify.example.com');

    clearActiveServer();
    assert.notEqual(getApiUrl(), 'https://soocify.example.com/api/v1');
  });
});
