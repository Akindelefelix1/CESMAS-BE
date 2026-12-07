import 'reflect-metadata';
import { validateEnvironment } from '../src/config/environment';

const requiredEnvironment = {
  DATABASE_URL: 'postgresql://user:pass@localhost:5432/cesmas',
  DATABASE_URL_UNPOOLED: 'postgresql://user:pass@localhost:5432/cesmas',
  AWS_ACCESS_KEY_ID: 'test-access-key',
  AWS_SECRET_ACCESS_KEY: 'test-secret-key',
  AWS_ENDPOINT_URL_S3: 'https://storage.example.com',
  AWS_REGION: 'us-east-2',
  JWT_ACCESS_SECRET: 'test-access-secret-with-more-than-32-characters',
  JWT_REFRESH_SECRET: 'test-refresh-secret-with-more-than-32-characters',
};

describe('frontend origin configuration', () => {
  it('allows the production frontend when no override is set', () => {
    const config = validateEnvironment(requiredEnvironment);

    expect(config.frontendOrigins).toEqual([
      'http://localhost:5173',
      'https://cesmas.onrender.com',
    ]);
  });

  it('trims whitespace and trailing slashes from configured origins', () => {
    const config = validateEnvironment({
      ...requiredEnvironment,
      FRONTEND_ORIGINS: ' https://cesmas.onrender.com/ , https://preview.cesmas.example/ ',
    });

    expect(config.frontendOrigins).toEqual([
      'https://cesmas.onrender.com',
      'https://preview.cesmas.example',
    ]);
  });
});
