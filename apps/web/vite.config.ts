import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// 개발 서버에서는 API를 같은 출처로 보이게 넘긴다. 운영에서는 API나 프록시가 빌드 결과를 함께 제공한다.
const api = process.env.MANDU_DEV_API ?? 'http://127.0.0.1:53000';

export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    proxy: { '/api': api, '/auth': api },
  },
  build: {
    target: 'es2022',
    sourcemap: false,
    // 글꼴과 그림을 data: 주소로 끼워 넣지 않는다. 보안 정책이 같은 출처의 파일만 허용한다.
    assetsInlineLimit: 0,
  },
});
