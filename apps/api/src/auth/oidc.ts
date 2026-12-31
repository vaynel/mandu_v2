import type { LoginAttempt } from '@mandu/db';
import * as client from 'openid-client';
import type { Config } from '../config.js';

export interface LoginStart {
  /** 브라우저를 보낼 Keycloak 로그인 주소. */
  url: URL;
  state: string;
  nonce: string;
  codeVerifier: string;
}

export interface VerifiedLogin {
  issuer: string;
  subject: string;
  displayName: string;
  email?: string;
  refreshToken: string;
  authenticatedAt?: Date;
}

export interface Oidc {
  start(reauthenticate?: boolean): Promise<LoginStart>;
  /** 콜백 주소의 code를 교환하고 ID 토큰을 검증한다. 어긋나면 예외를 던진다. */
  finish(callbackUrl: URL, expected: LoginAttempt & { createdAt: Date }): Promise<VerifiedLogin>;
  /** 갱신을 거절한 세션은 null, 일시 장애는 예외다. */
  refresh(token: string): Promise<string | null>;
  /** 로그인 서버의 세션까지 끝내는 주소. 끝나면 Mandu 첫 화면으로 돌아온다. */
  logoutUrl(): string;
}

/** Keycloak의 발급자 정보를 읽어 인증 코드 흐름(PKCE)을 준비한다. */
export async function connectOidc(config: Config): Promise<Oidc> {
  const configuration = await client.discovery(
    config.oidc.issuer,
    config.oidc.clientId,
    config.oidc.clientSecret,
    undefined,
    config.allowInsecureHttp ? { execute: [client.allowInsecureRequests] } : undefined,
  );
  configuration.timeout = 4;
  // 인증 시각을 쓰기 전에 발급자의 공개 키로 ID 토큰 서명도 확인한다.
  client.enableNonRepudiationChecks(configuration);
  const redirectUri = new URL('/auth/callback', config.publicUrl).href;

  return {
    async start(reauthenticate?: boolean) {
      const state = client.randomState();
      const nonce = client.randomNonce();
      const codeVerifier = client.randomPKCECodeVerifier();
      const url = client.buildAuthorizationUrl(configuration, {
        redirect_uri: redirectUri,
        scope: 'openid profile email',
        ...(reauthenticate && { prompt: 'login', max_age: '0' }),
        state,
        nonce,
        code_challenge: await client.calculatePKCECodeChallenge(codeVerifier),
        code_challenge_method: 'S256',
      });
      return { url, state, nonce, codeVerifier };
    },

    async finish(callbackUrl, expected) {
      // 서명, 발급자, 대상(client_id), 만료, nonce를 라이브러리가 검증한다.
      const tokens = await client.authorizationCodeGrant(configuration, callbackUrl, {
        expectedState: expected.state,
        expectedNonce: expected.nonce,
        pkceCodeVerifier: expected.codeVerifier,
        idTokenExpected: true,
        ...(expected.deletion && { maxAge: 300 }),
      });
      const claims = tokens.claims();
      if (claims === undefined) throw new Error('ID token is missing');

      const text = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined);
      if (!tokens.refresh_token) throw new Error('Refresh token is missing');
      const login: VerifiedLogin = {
        refreshToken: tokens.refresh_token,
        issuer: claims.iss,
        subject: claims.sub,
        displayName: (text(claims.name) ?? text(claims.preferred_username) ?? claims.sub).slice(0, 200),
      };
      if (expected.deletion) {
        // 일반 SSO나 갱신 시각을 쓰지 않는다. 서명된 인증 시각은 초 단위다.
        const at = claims.auth_time;
        const now = Date.now();
        if (!expected.createdAt || typeof at !== 'number' || !Number.isSafeInteger(at)
          || at < Math.floor(expected.createdAt.getTime() / 1000) || at * 1000 > now || at * 1000 <= now - 300_000) {
          throw new Error('Recent authentication required');
        }
        login.authenticatedAt = new Date(at * 1000);
      }
      // 확인되지 않은 이메일은 계정 정보로 쓰지 않는다.
      const email = text(claims.email);
      if (email !== undefined && claims.email_verified === true && email.length <= 320) login.email = email;
      return login;
    },

    async refresh(token) {
      try {
        const tokens = await client.refreshTokenGrant(configuration, token);
        return tokens.refresh_token ?? token;
      } catch (error) {
        if (error instanceof client.ResponseBodyError && error.error === 'invalid_grant') return null;
        throw error;
      }
    },

    logoutUrl() {
      return client.buildEndSessionUrl(configuration, { post_logout_redirect_uri: new URL('/', config.publicUrl).href }).href;
    },
  };
}
