# Canales y estado compartido

## Reparación de fuentes — 18 de octubre de 2026

Los gateways `ipfs.io`, `dweb.link` y sus equivalentes responden 429 porque
han retirado el servicio HTTP de servidor, según su [aviso oficial](https://gatewaychanges.ipfs.io/).
Se han mantenido las claves IPNS de los publicadores, cambiando el gateway a
Hypha. No se ha migrado HTTPAceProxy a C++.

| Fuente | Estado después del cambio |
| --- | --- |
| Elcano | Descarga verificada de ambas IPNS; 88 canales en la lista unificada del proveedor. |
| Af1cionados | 205 canales en 32 grupos. Los grupos enlazados por acortadores se resuelven primero contra el catálogo GitHub del mismo publicador, con coincidencia conservadora. Se corrige la identificación de M Ellas. |
| NewEra | 346 canales recuperados de una respuesta M3U válida descargada durante esta revisión. El gateway sigue siendo intermitente: se usa la copia persistida cuando la descarga falla. También se admite la descarga M3U incrustada en la página del publicador. No se considera resuelta la disponibilidad continua del origen. |
| AcePL | La API sigue sin responder. Se conservan 1.342 entradas distintas reconstruidas de la lista AIO que el servicio ya publicaba antes del reinicio. Son datos anteriores, sin disponibilidad actual acreditada. Se reintenta la API cada 30 minutos y una respuesta válida sustituye la copia. |
| MisterChire | HTTP devuelve 451 y HTTPS reinicia/cierra la conexión desde esta máquina. No se ha encontrado una alternativa verificable ni se presenta esta fuente como reparada. |

La comprobación aislada devuelve 1.924 entradas M3U y 1.775 IDs distintos,
frente a 1.537 IDs válidos anteriores: 238 IDs adicionales, sin perder ninguno
de los anteriores. Los recuentos cambian con las listas externas y no prueban
que todos los streams tengan peers o reproduzcan.

Las copias de NewEra y AcePL se guardan en el volumen Compose `source-cache`,
montado en `/app/source-cache`. Se escriben de forma atómica y solo se
reemplazan después de validar la nueva respuesta. Los fallos de actualización
no borran el catálogo anterior. Los logs distinguen respuestas guardadas de
remotas; una copia no se presenta como una descarga actual.

Se han limitado los tiempos de descarga de NewEra y AcePL. Elcano ya no
informa de un falso 304 cuando todas las descargas fallan sin lista previa.
AIO omite proveedores que todavía no tienen un diccionario de canales,
evita la excepción por `None.items()` y mantiene las demás fuentes disponibles.
Af1cionados se registra antes de descargar sus grupos para que una descarga
lenta no provoque que el proxy descarte su plugin durante el arranque.

Se modifica código dentro del submódulo `httproxy`; no se cambia su revisión
ni se actualiza al upstream. Validación adicional: siete pruebas de recuperación
con Python 3.11 en contenedor (`tests/test_source_recovery.py` dentro del
submódulo), compilación de los módulos cambiados, Compose y un proxy aislado
con el mismo motor. Se ha comprobado también un reinicio del proxy aislado.

## Revisión inicial de fuentes — 18 de octubre de 2026

El webplayer consume `httproxy:8888/aio`. `ENABLED_PLUGINS=all` y
`AIO_PLUGINS=all` incluyen todos los plugins disponibles; no hay un filtro de
configuración que esté descartando una fuente de playlist habilitada.

Los cuatro proveedores que enumera la [documentación actual de HTTPAceProxy](https://github.com/jopsis/HTTPAceProxy/blob/master/doc/PLUGIN-CONTROL.md)
(NewEra, Elcano, AcePL y Af1c1onados) ya están configurados. También está
MisterChire en la versión Python local. Esto compara proveedores del proxy;
no demuestra que todos los canales o enlaces publicados por ellos estén vigentes.

Estado observado desde esta máquina y sus logs:

| Fuente | Configuración | Resultado observado |
| --- | --- | --- |
| NewEra | IPNS configurada explícitamente en Compose | IPFS responde 429; `/newera` devuelve 500. No hay descarga actual válida. |
| Elcano | Dos IPNS predeterminadas del plugin | Ambas descargas reciben 429. No debe asumirse una lista actual por tener el plugin cargado. |
| AcePL | API pública `api.acestream.me/all` | La última agregación añade 1.421 entradas, pero las actualizaciones posteriores sufren timeouts. Puede estar sirviendo datos anteriores. |
| Af1c1onados | Catálogo GitHub `af1Series1/Tritolgia`, con fallback | 205 entradas en la última actualización. Algunos acortadores fallan por red o DNS; cobertura parcial posible. |
| MisterChire | Dominio con y sin `www` | Conexiones reiniciadas, sin subsecciones; `/misterchire` devuelve 500. AIO registra error al extraer su lista. |

`/aio` y `/api/channels` devolvieron 1.548 entradas tras la deduplicación de AIO.
El número de canales de una playlist no acredita reproducción ni peers activos.
`peer-checker` no estaba ejecutándose y el webplayer no usa su lista filtrada.

La [rama actual del proyecto de referencia](https://github.com/jopsis/HTTPAceProxy)
ha migrado a C++ y conserva Python como implementación antigua. No se ha
actualizado el submódulo ni migrado el proxy: sería un cambio separado que
requiere verificar compatibilidad y reproducción. Tampoco se han sustituido
IPNS por URLs nuevas cuya procedencia y contenido no se hayan comprobado.

El estado posterior a esta revisión inicial se recoge en la sección de reparación anterior.

## Favoritos e IDs manuales

- Los favoritos y los IDs añadidos por el buscador se guardan en el servidor,
  dentro de `/data/shared-state.json`, en el volumen `webplayer-data` de Compose.
- Con la TV a la vista, los navegadores consultan `/api/status` cada tres segundos
  y al volver a primer plano. Añadir o quitar favoritos afecta a todos los dispositivos.
- Un favorito es un canal, no un enlace. Los de la v1 se convierten al arrancar;
  el archivo anterior queda en `/data/shared-state.json.v1`.
- Los IDs manuales se publican también en `/api/guide`, categoría `custom`.
  Caducan cuatro horas después de su alta; volver a abrir el mismo ID no renueva
  el plazo. Después de caducar, añadirlo otra vez inicia un plazo nuevo.
- La caducidad usa el reloj del servidor y se conserva tras reinicios. Los IDs
  caducados desaparecen también de la vista de favoritos. No se interrumpe una
  reproducción que ya estaba abierta por eliminar su tarjeta del catálogo.
- Las escrituras reemplazan el archivo mediante rename y solo se confirman
  después de guardarse. No se requieren dependencias ni servicios nuevos.
- `docker compose down -v` elimina el volumen y sus datos. Lo visto en
  VOD está en el mismo volumen, en `vod-library.json` (ver `VOD/README.md`).

## Validación

- `node --test webplayer/shared-state.test.js`: fusión y eliminación de
  favoritos, reinicio, caducidad exacta a cuatro horas, duplicados y fallo de escritura.
- `node --check` del servidor, módulo de estado y JavaScript del navegador.
- `docker compose config --quiet` para las configuraciones normal y dev.
- Chromium con dos contextos independientes (escritorio y móvil): importación
  de favoritos anteriores, sincronización de altas/bajas sin recargar, ID añadido
  desde el buscador móvil visible en escritorio, persistencia al reiniciar y
  desaparición automática en ambos navegadores. La prueba de caducidad adelanta
  el vencimiento solo en un contenedor y volumen de prueba aislados.
