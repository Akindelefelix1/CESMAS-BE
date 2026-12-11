import { plainToInstance } from 'class-transformer';
import { IsEmail, IsInt, IsOptional, IsString, IsUrl, Min, validateSync } from 'class-validator';

class EnvironmentVariables {
  @IsString() NODE_ENV = 'development';
  @IsInt() @Min(1) PORT = 3000;
  @IsString() DATABASE_URL!: string;
  @IsString() DATABASE_URL_UNPOOLED!: string;
  @IsString() AWS_ACCESS_KEY_ID!: string;
  @IsString() AWS_SECRET_ACCESS_KEY!: string;
  @IsUrl({ require_tld: false }) AWS_ENDPOINT_URL_S3!: string;
  @IsString() AWS_REGION!: string;
  @IsString() JWT_ACCESS_SECRET!: string;
  @IsString() JWT_REFRESH_SECRET!: string;
  @IsString() FRONTEND_ORIGINS = 'http://localhost:5173,https://cesmas.onrender.com';
  @IsOptional() @IsString() ZOHO_MAIL_API_TOKEN?: string;
  @IsOptional() @IsUrl() ZOHO_MAIL_API_URL?: string;
  @IsOptional() @IsEmail() ZOHO_MAIL_FROM?: string;
  @IsOptional() @IsEmail() SUPER_ADMIN_EMAIL?: string;
  @IsOptional() @IsString() ZOHO_MAIL_FROM_NAME?: string;
  @IsOptional() @IsString() ZOHO_MAIL_CLIENT_ID?: string;
  @IsOptional() @IsString() ZOHO_MAIL_CLIENT_SECRET?: string;
  @IsOptional() @IsString() ZOHO_MAIL_REFRESH_TOKEN?: string;
  @IsOptional() @IsUrl() ZOHO_MAIL_TOKEN_URL?: string;
  @IsOptional() @IsString() FLW_SECRET_KEY?: string;
  @IsOptional() @IsString() FLW_SECRET_HASH?: string;
  @IsOptional() @IsUrl({ require_tld: false }) FLW_CALLBACK_URL?: string;
}

export function validateEnvironment(values: Record<string, unknown>): Record<string, unknown> {
  const port = values.PORT === undefined || values.PORT === '' ? 3000 : Number(values.PORT);
  const env = plainToInstance(EnvironmentVariables, { ...values, PORT: port }, { enableImplicitConversion: true });
  const errors = validateSync(env, { skipMissingProperties: false });
  if (errors.length > 0) throw new Error(`Invalid environment configuration: ${errors.map((e) => e.property).join(', ')}`);
  if (String(env.JWT_ACCESS_SECRET).length < 32 || String(env.JWT_REFRESH_SECRET).length < 32) {
    throw new Error('JWT secrets must each be at least 32 characters');
  }
  if (env.JWT_ACCESS_SECRET === env.JWT_REFRESH_SECRET) throw new Error('JWT secrets must be different');
  if (!['development', 'test', 'production'].includes(env.NODE_ENV)) throw new Error('NODE_ENV must be development, test, or production');
  if (!env.DATABASE_URL.startsWith('postgresql://') && !env.DATABASE_URL.startsWith('postgres://')) throw new Error('DATABASE_URL must be a PostgreSQL connection URL');
  if (!env.DATABASE_URL_UNPOOLED.startsWith('postgresql://') && !env.DATABASE_URL_UNPOOLED.startsWith('postgres://')) throw new Error('DATABASE_URL_UNPOOLED must be a PostgreSQL connection URL');
  const zohoMailValues = [
    values.ZOHO_MAIL_API_TOKEN,
    values.ZOHO_MAIL_API_URL,
    values.ZOHO_MAIL_FROM,
    values.ZOHO_MAIL_FROM_NAME,
  ];
  const configuredZohoMailValues = zohoMailValues.filter((value) => value !== undefined && String(value).trim() !== '').length;
  if (configuredZohoMailValues > 0 && configuredZohoMailValues !== zohoMailValues.length) {
    throw new Error('ZOHO_MAIL_API_TOKEN, ZOHO_MAIL_API_URL, ZOHO_MAIL_FROM, and ZOHO_MAIL_FROM_NAME must be configured together');
  }
  const zohoOAuthValues = [
    values.ZOHO_MAIL_CLIENT_ID,
    values.ZOHO_MAIL_CLIENT_SECRET,
    values.ZOHO_MAIL_REFRESH_TOKEN,
    values.ZOHO_MAIL_TOKEN_URL,
  ];
  const configuredZohoOAuthValues = zohoOAuthValues.filter((value) => value !== undefined && String(value).trim() !== '').length;
  if (configuredZohoOAuthValues > 0 && configuredZohoOAuthValues !== zohoOAuthValues.length) {
    throw new Error('ZOHO_MAIL_CLIENT_ID, ZOHO_MAIL_CLIENT_SECRET, ZOHO_MAIL_REFRESH_TOKEN, and ZOHO_MAIL_TOKEN_URL must be configured together');
  }
  const flutterwaveValues = [values.FLW_SECRET_KEY, values.FLW_SECRET_HASH, values.FLW_CALLBACK_URL];
  const configuredFlutterwaveValues = flutterwaveValues.filter((value) => value !== undefined && String(value).trim() !== '').length;
  if (configuredFlutterwaveValues > 0 && configuredFlutterwaveValues !== flutterwaveValues.length) {
    throw new Error('FLW_SECRET_KEY, FLW_SECRET_HASH, and FLW_CALLBACK_URL must be configured together');
  }
  if (configuredFlutterwaveValues === flutterwaveValues.length) {
    if (String(env.FLW_SECRET_HASH).trim().length < 32) throw new Error('FLW_SECRET_HASH must be at least 32 characters');
    const callback = new URL(String(env.FLW_CALLBACK_URL));
    if (!callback.pathname.endsWith('/api/v1/admissions/public/payments/callback')) throw new Error('FLW_CALLBACK_URL must target /api/v1/admissions/public/payments/callback');
    if (env.NODE_ENV === 'production' && callback.protocol !== 'https:') throw new Error('FLW_CALLBACK_URL must use HTTPS in production');
  }
  return {
    ...values,
    port: env.PORT,
    frontendOrigins: env.FRONTEND_ORIGINS.split(',').map((origin) => origin.trim().replace(/\/+$/, '')).filter(Boolean),
  };
}
