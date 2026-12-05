import {
  CreateBucketCommand,
  GetObjectCommand,
  HeadBucketCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';

export type { S3Client };

export interface S3Config {
  endpoint: string;
  region: string;
  accessKey: string;
  secretKey: string;
  forcePathStyle?: boolean;
}

export function createS3Client(config: S3Config): S3Client {
  return new S3Client({
    endpoint: config.endpoint,
    region: config.region,
    credentials: {
      accessKeyId: config.accessKey,
      secretAccessKey: config.secretKey,
    },
    forcePathStyle: config.forcePathStyle ?? true,
  });
}

export async function ensureS3BucketExists(client: S3Client, bucket: string): Promise<void> {
  try {
    await client.send(new HeadBucketCommand({ Bucket: bucket }));
  } catch {
    try {
      await client.send(new CreateBucketCommand({ Bucket: bucket }));
    } catch (err) {
      const ready = await checkS3BucketReady(client, bucket);
      if (!ready) {
        throw err;
      }
    }
  }
}

export async function checkS3BucketReady(client: S3Client, bucket: string): Promise<boolean> {
  try {
    await client.send(new HeadBucketCommand({ Bucket: bucket }));
    return true;
  } catch {
    return false;
  }
}

export async function putS3Object(
  client: S3Client,
  params: { bucket: string; key: string; body: Buffer; contentType: string },
): Promise<void> {
  await client.send(
    new PutObjectCommand({
      Bucket: params.bucket,
      Key: params.key,
      Body: params.body,
      ContentType: params.contentType,
    }),
  );
}

export async function getS3ObjectBuffer(
  client: S3Client,
  params: { bucket: string; key: string },
): Promise<Buffer> {
  const res = await client.send(
    new GetObjectCommand({
      Bucket: params.bucket,
      Key: params.key,
    }),
  );
  if (!res.Body) {
    throw new Error(`Empty S3 body for ${params.bucket}/${params.key}`);
  }
  const bytes = await res.Body.transformToByteArray();
  return Buffer.from(bytes);
}
