import { Injectable, Logger } from '@nestjs/common';
import { v2 as cloudinary } from 'cloudinary';
import { ConfigService } from '@nestjs/config';
import * as fs from 'node:fs';

@Injectable()
export class CloudinaryService {
  private readonly logger = new Logger(CloudinaryService.name);

  constructor(private readonly configService: ConfigService) {
    cloudinary.config({
      cloud_name: this.configService.get<string>('CLOUDINARY_CLOUD_NAME'),
      api_key: this.configService.get<string>('CLOUDINARY_API_KEY'),
      api_secret: this.configService.get<string>('CLOUDINARY_API_SECRET'),
    });
  }

  async uploadImage(filePath: string): Promise<any> {
    this.logger.log('uploading image to cloudinary');
    this.logger.log(filePath);
    try {
      const result = await cloudinary.uploader.upload(filePath, {
        folder: 'quintero_tennis', // Optional: specify folder for image storage in Cloudinary
      });
      fs.unlink(filePath, (err) => {
        if (err) {
          this.logger.error(`Failed to delete file: ${filePath}`, err);
        } else {
          this.logger.log(`Successfully deleted file: ${filePath}`);
        }
      });
      return result;
    } catch (error) {
      throw new Error(`Failed to upload image to Cloudinary: ${error.message}`);
    }
  }

  async uploadImageBuffer(file: Buffer): Promise<any> {
    return new Promise((resolve, reject) => {
      cloudinary.uploader
        .upload_stream({ resource_type: 'image' }, (error, result) => {
          if (error) return reject(error);
          resolve(result);
        })
        .end(file); // Pass the file buffer here
    });
  }

  async uploadProtectedImage(file: Buffer): Promise<{ publicId: string; format: string }> {
    return new Promise((resolve, reject) => {
      cloudinary.uploader.upload_stream({
        resource_type: 'image', type: 'authenticated', folder: 'quintero_tennis/tournaments',
        allowed_formats: ['jpg', 'jpeg', 'png', 'webp'],
      }, (error, result) => {
        if (error || !result) return reject(error || new Error('Image upload failed'));
        resolve({ publicId: result.public_id, format: result.format });
      }).end(file);
    });
  }

  protectedImageUrl(publicId: string, format: string): string {
    return cloudinary.utils.private_download_url(publicId, format, {
      resource_type: 'image', type: 'authenticated',
      expires_at: Math.floor(Date.now() / 1000) + 60,
    });
  }

  async deleteProtectedImage(publicId: string): Promise<void> {
    await cloudinary.uploader.destroy(publicId, { resource_type: 'image', type: 'authenticated', invalidate: true });
  }

  async deleteImage(publicId: string): Promise<any> {
    try {
      const result = await cloudinary.uploader.destroy(publicId);
      return result;
    } catch (error) {
      throw new Error(`Failed to delete image from Cloudinary: ${error.message}`);
    }
  }
}
