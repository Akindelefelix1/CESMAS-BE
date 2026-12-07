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

describe('Zoho Mail configuration', () => {
  const mailSettings = {
    ZOHO_MAIL_API_TOKEN: 'test-access-token',
    ZOHO_MAIL_API_URL: 'https://mail.zoho.com/api/accounts/123/messages',
    ZOHO_MAIL_FROM: 'verify@example.com',
    ZOHO_MAIL_FROM_NAME: 'CESMAS',
  };

  it('accepts a complete Zoho Mail API configuration', () => {
    expect(() => validateEnvironment({ ...requiredEnvironment, ...mailSettings })).not.toThrow();
  });

  it('rejects partially configured Zoho Mail settings', () => {
    expect(() => validateEnvironment({
      ...requiredEnvironment,
      ZOHO_MAIL_API_TOKEN: 'test-access-token',
    })).toThrow('ZOHO_MAIL_API_TOKEN, ZOHO_MAIL_API_URL, ZOHO_MAIL_FROM, and ZOHO_MAIL_FROM_NAME must be configured together');
  });

  it('requires all OAuth refresh settings when any one is supplied', () => {
    expect(() => validateEnvironment({
      ...requiredEnvironment,
      ...mailSettings,
      ZOHO_MAIL_CLIENT_ID: 'client-id',
    })).toThrow('ZOHO_MAIL_CLIENT_ID, ZOHO_MAIL_CLIENT_SECRET, ZOHO_MAIL_REFRESH_TOKEN, and ZOHO_MAIL_TOKEN_URL must be configured together');
  });
});
