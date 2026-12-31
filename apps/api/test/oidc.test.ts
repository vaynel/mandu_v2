import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { connectOidc } from '../src/auth/oidc.js';
import { newToken } from '../src/auth/session.js';
import { loadConfig } from '../src/config.js';

it('삭제 본인 확인에서 로그인 서버가 공개한 키로 서명을 확인한 인증 시각만 받는다', async () => {
  const issuer = 'https://login.example/realms/test';
  const config = loadConfig({
    MANDU_PUBLIC_URL: 'https://mandu.example',
    MANDU_OIDC_ISSUER: issuer,
    MANDU_OIDC_CLIENT_ID: 'mandu-web',
    MANDU_OIDC_CLIENT_SECRET: newToken(),
    MANDU_SESSION_SECRET: newToken(),
  });
  const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  let token = '';
  vi.stubGlobal('fetch', async (url: string | URL) => {
    switch (String(url)) {
      case issuer + '/.well-known/openid-configuration':
        return Response.json({ issuer, authorization_endpoint: issuer + '/auth', token_endpoint: issuer + '/token', jwks_uri: issuer + '/keys' });
      case issuer + '/keys':
        return Response.json({ keys: [{ ...keys.publicKey.export({ format: 'jwk' }), kid: 'test', alg: 'RS256', use: 'sig' }] });
      case issuer + '/token':
        return Response.json({ token_type: 'Bearer', access_token: newToken(), refresh_token: newToken(), id_token: token });
      default:
        throw new Error('Unexpected endpoint');
    }
  });
  try {
    const oidc = await connectOidc(config);
    const start = await oidc.start(true);
    const now = Math.floor(Date.now() / 1000);
    const expected = { ...start, returnTo: '/', createdAt: new Date(now * 1000), deletion: { project: randomUUID(), userId: '1' } };
    const callback = () => new URL(`https://mandu.example/auth/callback?code=${randomUUID()}&state=${start.state}`);
    const claims = { iss: issuer, sub: 'test', aud: config.oidc.clientId, iat: now, exp: now + 300, nonce: start.nonce, auth_time: now };
    const content = encode({ alg: 'RS256', kid: 'test' }) + '.' + encode(claims);
    const signature = sign('RSA-SHA256', Buffer.from(content), keys.privateKey);
    token = content + '.' + signature.toString('base64url');
    await expect(oidc.finish(callback(), expected)).resolves.toMatchObject({ authenticatedAt: expected.createdAt });
    signature[0] = signature[0]! ^ 1;
    token = content + '.' + signature.toString('base64url');
    await expect(oidc.finish(callback(), expected)).rejects.toThrow();
  } finally {
    vi.unstubAllGlobals();
  }
});
