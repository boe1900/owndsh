import { createClient } from '@hey-api/openapi-ts';
import { resolve } from 'node:path';

const projectRoot = resolve(import.meta.dirname, '..');

await createClient({
  input: resolve(projectRoot, '../contracts/enterprise-openapi.yaml'),
  output: resolve(projectRoot, 'src/api/generated'),
  plugins: ['@hey-api/typescript', '@hey-api/client-fetch', '@hey-api/sdk']
});
