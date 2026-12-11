import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';

const BUCKET = 'uploads';

@Injectable()
export class StorageService implements OnModuleDestroy {
  private readonly client = new S3Client({
    endpoint: process.env.AWS_ENDPOINT_URL_S3!,
    region: process.env.AWS_REGION!,
    credentials: {
      accessKeyId: process.env.AWS_ACCESS_KEY_ID!,
      secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY!,
    },
    forcePathStyle: true,
  });

  async upload(key: string, body: Buffer, contentType: string): Promise<void> {
    await this.client.send(new PutObjectCommand({ Bucket: BUCKET, Key: key, Body: body, ContentType: contentType }));
  }

  async download(key: string) {
    return this.client.send(new GetObjectCommand({ Bucket: BUCKET, Key: key }));
  }

  async delete(key: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: BUCKET, Key: key }));
  }

  async verifyRoundTrip(): Promise<void> {
    const key = `_health-check/${randomUUID()}.txt`;
    const value = `cesmas-neon-check-${randomUUID()}`;
    let uploaded = false;

    try {
      await this.client.send(new PutObjectCommand({ Bucket: BUCKET, Key: key, Body: value, ContentType: 'text/plain' }));
      uploaded = true;
      const response = await this.client.send(new GetObjectCommand({ Bucket: BUCKET, Key: key }));
      const actual = await response.Body?.transformToString();
      if (actual !== value) throw new Error('Neon Object Storage returned unexpected content');
    } finally {
      if (uploaded) await this.client.send(new DeleteObjectCommand({ Bucket: BUCKET, Key: key }));
    }
  }

  async onModuleDestroy(): Promise<void> {
    this.client.destroy();
  }
}
