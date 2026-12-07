import { plainToInstance } from 'class-transformer';
import { IsInt, IsString, Min, validateSync, IsUrl } from 'class-validator';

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
  @IsString() FRONTEND_ORIGINS = 'http://localhost:5173';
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
  return {
    ...values,
    port: env.PORT,
    frontendOrigins: env.FRONTEND_ORIGINS.split(',').map((origin) => origin.trim()),
  };
}
