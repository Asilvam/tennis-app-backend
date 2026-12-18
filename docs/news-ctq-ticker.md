# Publicaciones del ticker CTQ

La API se incorpora a `news-ctq`. Las publicaciones manuales se guardan en
`news_ctq_publications`; el RSS sigue en `news_ctq`. No cambia el contrato de
`GET /news-ctq` ni su sincronizacion.

| Metodo | Ruta | Acceso |
| --- | --- | --- |
| GET | `/news-ctq/ticker?limit=10` | Publico |
| GET | `/news-ctq/admin?page=1&limit=10` | Administrador activo |
| POST | `/news-ctq/admin` | Administrador activo |
| PATCH | `/news-ctq/admin/:id` | Administrador activo |

Las rutas de administracion requieren un JWT valido y verifican el rol y
estado actuales en la base de datos. Las listas admiten entre 1 y 50 filas.

Para un aviso recurrente, envia `vigenciaMensual: { "desdeDia": 1, "hastaDia": 5 }`
con `publicarDesde` y `publicarHasta` en `null`. Ambos dias son inclusivos, del
1 al 28 para que existan en todos los meses, y se calculan en `America/Santiago`.
El ticker devuelve el fin exclusivo de la aparicion actual en `publicarHasta`.
Enviar `vigenciaMensual: null` permite volver a una publicacion de una sola vez.
No hay cron, migracion ni duplicados. Las publicaciones archivadas nunca aparecen.

Para verificar contra MongoDB local:
`NEWS_TEST_MONGO_PORT=27185 npm run test:e2e -- --runInBand news-monthly-mongo.e2e-spec.ts`.
La prueba usa una base aislada en localhost y la elimina al finalizar.
La lista administrativa incluye los borradores, archivados y vencidos, y
devuelve `{ publicaciones, page, limit, total }`.

Ejemplo de aviso programado (fechas ilustrativas):

```json
{
  "titulo": "Cancha 2 en mantencion",
  "tipo": "aviso",
  "prioridad": "alta",
  "estado": "publicado",
  "publicarDesde": "2026-12-18T08:00:00-03:00",
  "publicarHasta": "2026-12-19T22:00:00-03:00",
  "url": "/dashboard"
}
```

- `titulo` es obligatorio al crear. `resumen` y `url` son opcionales.
- Los valores por defecto son `tipo: ctq`, `prioridad: normal` y `estado: borrador`.
- Los tipos manuales son `ctq`, `aviso` y `resultado`. Las prioridades son
  `normal`, `alta` y `urgente`.
- `PATCH` omite los campos que no deben cambiar y acepta `null` para limpiar
  resumen, URL o fechas de vigencia. Para retirar un titular, usar
  `{ "estado": "archivado" }`. No hay borrado fisico.
- Las fechas de vigencia requieren una zona explicita (`Z` o un desfase)
  y se devuelven en UTC. El inicio es inclusivo y el fin exclusivo.
  Para publicar inmediatamente, omitir el inicio. Si no hay fin, permanece
  visible hasta archivarlo o volverlo a borrador.
- Los enlaces aceptan rutas internas o HTTPS sin credenciales. El contenido
  es texto plano; el frontend no debe renderizarlo como HTML.

El ticker entrega `{ publicaciones }`. Cada entrada incluye `id`, `titulo`,
`resumen`, `url`, `tipo`, `prioridad`, `origen`, `fuente`, `fecha` y
`publicarHasta`. Incluye primero los titulares manuales publicados y vigentes,
ordenados por prioridad y fecha de publicacion; el RSS completa los lugares
restantes con fuente `Punto de Break`. La vigencia se evalua en cada lectura;
no requiere otra tarea programada.

## Verificacion local

```sh
npx --no-install jest --runInBand src/news-ctq
npx --no-install jest --config test/jest-e2e.json --runInBand test/news-publication.e2e-spec.ts
npx --no-install tsc --noEmit --incremental false -p tsconfig.build.json
```

Las pruebas HTTP usan JWT local y persistencia simulada. No requieren Atlas,
el RSS real ni el microservicio de pagos.
