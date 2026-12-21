# Reacciones del carrusel del inicio

Las reacciones pertenecen a las fotos del club, no a Avisos ni a las imágenes
institucionales. Se usan los UUID existentes de las fotos y el ID MongoDB de la
cuenta activa, obtenido a partir del JWT. No se acepta un ID de usuario del
cliente.

| Ruta | Acceso | Respuesta |
| --- | --- | --- |
| `GET /home-carousel/reactions` | Público | Conteos por UUID de foto vigente |
| `GET /home-carousel/me/reactions` | JWT | Reacción propia por UUID de foto vigente |
| `PUT /home-carousel/photos/:id/reaction` | JWT | Reacción propia y conteos actualizados |
| `DELETE /home-carousel/photos/:id/reaction` | JWT | Reacción propia nula y conteos actualizados |
| `GET /home-carousel/admin/reactions` | JWT de administrador | Conteos de todas las fotos, incluidas las ocultas, programadas o vencidas |

El cuerpo de PUT es `{ "reaction": "like" }`; también admite `love`,
`applause`, `fire` y `tennis`. PUT reemplaza la reacción existente y repetir
la misma petición no suma votos. DELETE retira la reacción del actor. Para
modificar una reacción la foto debe estar visible y vigente. Ningún conteo
expone identidades. Las lecturas envían `no-store`.

La vigencia usa `America/Santiago`: la fecha inicial comienza al inicio de ese
día y la final es inclusiva hasta el inicio del día siguiente. La vigencia se
comprueba con la foto bloqueada dentro de la transacción, también si MongoDB
reintenta la operación. Las respuestas de escritura también son `no-store`.

MongoDB usa una colección separada con clave primaria formada por UUID de foto
e ID de socio. Ocultar, vencer, reordenar o reactivar no cambia esos registros.
Subir otra vez el mismo archivo crea una publicación con un UUID nuevo y cero
reacciones; cambiar la vigencia de la existente no crea otra publicación.
Las escrituras y el borrado definitivo se serializan usando el documento de
configuración en una transacción; reaccionar no aumenta la revisión usada por el
editor. La eliminación de Cloudinary sigue siendo posterior al commit de MongoDB.
No se requiere migrar datos existentes; las transacciones requieren MongoDB
Atlas, un replica set o un clúster fragmentado.

Pruebas enfocadas: `npm test -- --runInBand home-carousel`. Usan dobles de MongoDB
para el servicio y JWT real para el contrato HTTP local; no se conectan a Atlas.
