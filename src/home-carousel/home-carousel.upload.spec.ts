import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';
import { AdminGuard } from '../auth/guards/admin.guard';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { HomeCarouselController } from './home-carousel.controller';
import { validateCarouselFiles } from './home-carousel.policy';
import { HomeCarouselService } from './home-carousel.service';

describe('Home carousel multipart size limit', () => {
  let app: INestApplication;
  const upload = jest.fn((files: Express.Multer.File[]) => {
    validateCarouselFiles(files);
    return { count: files.length };
  });

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [HomeCarouselController],
      providers: [{ provide: HomeCarouselService, useValue: { upload } }],
    }).overrideGuard(JwtAuthGuard).useValue({ canActivate: () => true })
      .overrideGuard(AdminGuard).useValue({ canActivate: () => true }).compile();
    app = module.createNestApplication();
    await app.init();
  });

  afterAll(async () => app?.close());

  function send(size: number) {
    const image = Buffer.alloc(size);
    Buffer.from('89504e470d0a1a0a', 'hex').copy(image);
    return request(app.getHttpServer()).post('/home-carousel/admin/photos?revision=0')
      .field('details', JSON.stringify({ descriptions: [''], from: null, until: null }))
      .attach('photos', image, { filename: 'fixture.png', contentType: 'image/png' });
  }

  it('passes an image of exactly 10 MB to the service', async () => {
    await send(10_000_000).expect(201, { count: 1 });
  });

  it('rejects an image one byte larger before the service or Cloudinary', async () => {
    upload.mockClear();
    await send(10_000_001).expect(413);
    expect(upload).not.toHaveBeenCalled();
  });
});
