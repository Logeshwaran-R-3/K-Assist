// Presign Lambda (T-AWS-05): signs short-lived S3 URLs after presign.mjs
// authorization. Event: {action:'put'|'get', principal:{userId,role,shopIds,
// status?}, kind, shopId, subId?, contentType?, contentLength?, fileName?|key?}
// Response: {statusCode, body:{url,key,expiresIn} | {error:{code,message}}}
// AWS SDK v3 is provided by the Lambda Node.js runtime; no keys in env
// (execution role signs). Principal resolution from JWT -> Aurora
// memberships lands with the API chassis (T-AWS-06); the event carries the
// already-resolved principal like the API skeleton.
import { S3Client, PutObjectCommand, GetObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { authorizePresignPut, authorizePresignGet, PresignError } from './presign.mjs';

const client = new S3Client({});
const BUCKET = process.env.DOCS_BUCKET_NAME;

export async function handler(event) {
  try {
    if (!BUCKET) throw new PresignError(500, 'INTERNAL', 'DOCS_BUCKET_NAME is not configured');
    const action = event.action ?? 'put';
    if (action === 'put') {
      const auth = authorizePresignPut({ ...event, uuid: event.uuid ?? globalThis.crypto.randomUUID() });
      const url = await getSignedUrl(client, new PutObjectCommand({
        Bucket: BUCKET, Key: auth.key, ContentType: event.contentType, ContentLength: event.contentLength,
      }), { expiresIn: auth.expiresIn });
      return { statusCode: 200, body: JSON.stringify({ url, key: auth.key, expiresIn: auth.expiresIn }) };
    }
    if (action === 'get') {
      const auth = authorizePresignGet(event);
      const url = await getSignedUrl(client, new GetObjectCommand({ Bucket: BUCKET, Key: auth.key }), { expiresIn: auth.expiresIn });
      return { statusCode: 200, body: JSON.stringify({ url, key: auth.key, expiresIn: auth.expiresIn }) };
    }
    throw new PresignError(400, 'VALIDATION', `Unknown action: ${action}`);
  } catch (e) {
    if (e instanceof PresignError) {
      return { statusCode: e.status, body: JSON.stringify({ error: { code: e.code, message: e.message } }) };
    }
    return { statusCode: 500, body: JSON.stringify({ error: { code: 'INTERNAL', message: 'Internal error' } }) };
  }
}
