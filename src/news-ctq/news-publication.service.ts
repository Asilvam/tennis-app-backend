import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Cron, CronExpression } from '@nestjs/schedule';
import { DateTime } from 'luxon';
import { Error as MongooseError, Model } from 'mongoose';
import { NewsPublicationDto } from './dto/news-publication.dto';
import { NewsCTQ } from './entities/news-ctq.entity';
import { NewsPublication } from './entities/news-publication.entity';
import { publicationPriority, publicationPriorityRank, publicationTypes } from './news-publication.types';

function safePublicationUrl(value: string | null): string | null {
  if (value === null) return null;
  if (/[\s\\\u0000-\u001f\u007f]/.test(value)) return null;
  if (value.startsWith('/') && !value.startsWith('//')) return value;
  if (!/^https:\/\//i.test(value)) return null;
  try {
    const url = new URL(value);
    return url.hostname && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

type StoredPublication = NewsPublication & { _id: { toString(): string } };

function publicationResponse(row: StoredPublication) {
  return {
    id: row._id.toString(),
    titulo: row.titulo,
    resumen: row.resumen,
    url: row.url,
    tipo: row.tipo,
    prioridad: publicationPriority(row.tipo),
    estado: row.estado,
    publicarDesde: row.publicarDesde?.toISOString() ?? null,
    publicarHasta: row.publicarHasta?.toISOString() ?? null,
    vigenciaMensual: row.vigenciaMensual
      ? { desdeDia: row.vigenciaMensual.desdeDia, hastaDia: row.vigenciaMensual.hastaDia }
      : null,
    fechaPublicacion: row.fechaPublicacion?.toISOString() ?? null,
    creadoEn: row.createdAt.toISOString(),
    actualizadoEn: row.updatedAt.toISOString(),
  };
}

@Injectable()
export class NewsPublicationService {
  constructor(
    @InjectModel(NewsPublication.name) private readonly publications: Model<NewsPublication>,
    @InjectModel(NewsCTQ.name) private readonly rss: Model<NewsCTQ>,
  ) {}

  @Cron(CronExpression.EVERY_MINUTE)
  async archiveScheduledPublications() {
    await this.archiveExpired();
  }

  async archiveExpired(now = new Date()) {
    return this.publications.updateMany({
      estado: 'publicado',
      vigenciaMensual: null,
      publicarHasta: { $type: 'date', $lte: now },
    }, { $set: { estado: 'archivado' }, $inc: { __v: 1 } }).exec();
  }

  async ticker(limit: number, now = new Date()) {
    const chile = DateTime.fromJSDate(now, { zone: 'America/Santiago' });
    const priorityBranches = publicationTypes
      .filter((tipo) => publicationPriority(tipo) !== 'normal')
      .map((tipo) => ({
        case: { $eq: ['$tipo', tipo] },
        then: publicationPriorityRank[publicationPriority(tipo)],
      }));
    const publications = await this.publications
      .aggregate<StoredPublication>([{ $match: {
        estado: 'publicado',
        fechaPublicacion: { $lte: now },
        $or: [
          {
            vigenciaMensual: null,
            $and: [
              { $or: [{ publicarDesde: null }, { publicarDesde: { $lte: now } }] },
              { $or: [{ publicarHasta: null }, { publicarHasta: { $gt: now } }] },
            ],
          },
          {
            'vigenciaMensual.desdeDia': { $lte: chile.day },
            'vigenciaMensual.hastaDia': { $gte: chile.day },
          },
        ],
      } }, {
        // Legacy rows can still have a manually assigned rank; order by type before limiting.
        $set: { prioridad: { $switch: { branches: priorityBranches, default: publicationPriorityRank.normal } } },
      }, { $sort: { prioridad: -1, fechaPublicacion: -1, _id: -1 } }, { $limit: limit }])
      .exec();
    const remaining = limit - publications.length;
    const rss =
      remaining > 0
        ? await this.rss
            .find({ titulo: { $ne: '' }, fecha: { $lte: now } })
            .sort({ fecha: -1, _id: -1 })
            .limit(remaining)
            .select('titulo url resumen fecha')
            .lean()
            .exec()
        : [];

    return {
      publicaciones: [
        ...publications.map((row) => ({
          id: row._id.toString(),
          titulo: row.titulo,
          resumen: row.resumen,
          url: row.url,
          tipo: row.tipo,
          prioridad: publicationPriority(row.tipo),
          origen: 'manual' as const,
          fuente: 'Club de Tenis Quintero',
          fecha: (row.publicarDesde && row.publicarDesde > row.fechaPublicacion
            ? row.publicarDesde
            : row.fechaPublicacion
          ).toISOString(),
          publicarHasta: row.vigenciaMensual
            ? chile.set({ day: row.vigenciaMensual.hastaDia + 1 }).startOf('day').toUTC().toISO()
            : row.publicarHasta?.toISOString() ?? null,
        })),
        ...rss.map((row) => ({
          id: row._id.toString(),
          titulo: row.titulo,
          resumen: row.resumen || null,
          url: row.url ? safePublicationUrl(row.url) : null,
          tipo: 'noticia' as const,
          prioridad: 'normal' as const,
          origen: 'rss' as const,
          fuente: 'Punto de Break',
          fecha: row.fecha.toISOString(),
          publicarHasta: null,
        })),
      ],
    };
  }

  async list(page: number, limit: number) {
    const [rows, total] = await Promise.all([
      this.publications
        .find()
        .sort({ createdAt: -1, _id: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean()
        .exec(),
      this.publications.countDocuments().exec(),
    ]);
    return { publicaciones: rows.map(publicationResponse), page, limit, total };
  }

  async create(input: NewsPublicationDto, now = new Date()) {
    if (!input.titulo) throw new BadRequestException('El titulo es obligatorio.');
    if (input.estado === 'archivado')
      throw new BadRequestException('Una publicacion nueva debe ser borrador o publicada.');
    const row = new this.publications({ tipo: 'ctq', prioridad: publicationPriorityRank.normal, estado: 'borrador' });
    this.applyInput(row, input, now);
    return publicationResponse(await row.save());
  }

  async update(id: string, input: NewsPublicationDto, now = new Date()) {
    if (!/^[a-f\d]{24}$/i.test(id)) throw new BadRequestException('Identificador de publicacion invalido.');
    if (Object.keys(input).length === 0) throw new BadRequestException('Indica al menos un campo para editar.');
    const row = await this.publications.findById(id).exec();
    if (!row) throw new NotFoundException('Publicacion no encontrada.');
    if (row.estado === 'publicado' && !row.vigenciaMensual && row.publicarHasta
      && row.publicarHasta <= now && input.estado !== 'archivado')
      throw new ConflictException('La publicacion ya vencio.');
    this.applyInput(row, input, now);
    try {
      return publicationResponse(await row.save());
    } catch (error) {
      if (error instanceof MongooseError.VersionError)
        throw new ConflictException('La publicacion cambio. Vuelve a cargarla antes de editar.');
      throw error;
    }
  }

  private applyInput(row: NewsPublication, input: NewsPublicationDto, now: Date) {
    if (input.titulo !== undefined) row.titulo = input.titulo;
    if (input.resumen !== undefined) row.resumen = input.resumen || null;
    if (input.url !== undefined) {
      const url = safePublicationUrl(input.url);
      if (input.url !== null && url === null)
        throw new BadRequestException('Usa una ruta interna o un enlace HTTPS sin credenciales.');
      row.url = url;
    }
    if (input.tipo !== undefined) row.tipo = input.tipo;
    row.prioridad = publicationPriorityRank[publicationPriority(row.tipo)];
    if (input.publicarDesde !== undefined)
      row.publicarDesde = input.publicarDesde === null ? null : new Date(input.publicarDesde);
    if (input.publicarHasta !== undefined)
      row.publicarHasta = input.publicarHasta === null ? null : new Date(input.publicarHasta);
    if (input.vigenciaMensual !== undefined) row.vigenciaMensual = input.vigenciaMensual;
    if (row.vigenciaMensual) {
      const { desdeDia, hastaDia } = row.vigenciaMensual;
      if (![desdeDia, hastaDia].every((day) => Number.isInteger(day) && day >= 1 && day <= 28) || desdeDia > hastaDia)
        throw new BadRequestException('Elige un rango mensual valido entre los dias 1 y 28.');
      if (row.publicarDesde || row.publicarHasta)
        throw new BadRequestException('La vigencia mensual no se puede combinar con fechas unicas.');
    }
    if ([row.publicarDesde, row.publicarHasta].some((date) => date && !Number.isFinite(date.getTime())))
      throw new BadRequestException('Las fechas de vigencia deben ser validas.');
    if (row.publicarDesde && row.publicarHasta && row.publicarHasta <= row.publicarDesde)
      throw new BadRequestException('El fin de vigencia debe ser posterior al inicio.');

    const publishing = input.estado === 'publicado' && row.estado !== 'publicado';
    if (publishing && row.publicarHasta && row.publicarHasta <= now)
      throw new BadRequestException('No se puede publicar un titular ya vencido.');
    if (input.estado !== undefined) row.estado = input.estado;
    if (publishing) row.fechaPublicacion = now;
  }
}
