import { v2 as cloudinary } from 'cloudinary';

import { AppError } from '../common/errors/AppError';
import { env } from './env';

export function isCloudinaryConfigured(): boolean {
  return Boolean(
    env.CLOUDINARY_CLOUD_NAME &&
      env.CLOUDINARY_API_KEY &&
      env.CLOUDINARY_API_SECRET
  );
}

function ensureCloudinaryConfigured(): void {
  if (!isCloudinaryConfigured()) {
    throw AppError.serviceUnavailable(
      'CLOUDINARY_NOT_CONFIGURED',
      'ক্লাউডিনারি কনফিগার করা নেই (.env যাচাই করুন)'
    );
  }
  cloudinary.config({
    cloud_name: env.CLOUDINARY_CLOUD_NAME,
    api_key: env.CLOUDINARY_API_KEY,
    api_secret: env.CLOUDINARY_API_SECRET,
    secure: true,
  });
}

export type MediaEntityFolder = 'products' | 'shops';

export interface SignedUploadResponse {
  readonly uploadUrl: string;
  readonly apiKey: string;
  readonly cloudName: string;
  readonly timestamp: number;
  readonly folder: string;
  readonly allowedFormats: string;
  readonly transformation: string;
  readonly signature: string;
}

export function createSignedUploadParams(params: {
  readonly shopId: string;
  readonly entity: MediaEntityFolder;
}): SignedUploadResponse {
  ensureCloudinaryConfigured();

  const timestamp = Math.floor(Date.now() / 1000);
  const folder = `${env.CLOUDINARY_BASE_FOLDER}/${params.shopId}/${params.entity}`;
  const allowedFormats = 'jpg,jpeg,png,webp';
  const transformation = 'c_limit,w_1080,h_1080,q_auto:good,f_webp';

  const signPayload: Record<string, string | number> = {
    allowed_formats: allowedFormats,
    folder,
    timestamp,
    transformation,
  };

  const signature = cloudinary.utils.api_sign_request(
    signPayload,
    env.CLOUDINARY_API_SECRET
  );

  return {
    uploadUrl: `https://api.cloudinary.com/v1_1/${env.CLOUDINARY_CLOUD_NAME}/image/upload`,
    apiKey: env.CLOUDINARY_API_KEY,
    cloudName: env.CLOUDINARY_CLOUD_NAME,
    timestamp,
    folder,
    allowedFormats,
    transformation,
    signature,
  };
}

export function isTrustedCloudinaryUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' || parsed.hostname !== 'res.cloudinary.com') {
      return false;
    }
    if (!env.CLOUDINARY_CLOUD_NAME) {
      return true;
    }
    return parsed.pathname.startsWith(`/${env.CLOUDINARY_CLOUD_NAME}/`);
  } catch {
    return false;
  }
}

export async function destroyCloudinaryAsset(publicId: string): Promise<void> {
  if (!isCloudinaryConfigured() || !publicId) {
    return;
  }
  ensureCloudinaryConfigured();
  await cloudinary.uploader.destroy(publicId, { invalidate: true });
}
