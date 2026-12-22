# Disponibilidad manual por subgrupo

**Check peers** comprueba la disponibilidad de los IDs AceStream del subgrupo
seleccionado. Los peers son información adicional; ya no deciden el color.
No hay barridos automáticos, tareas programadas ni contenedor adicional.

| Color | Evidencia |
| --- | --- |
| Verde | FFmpeg decodifica al menos 3 fotogramas y 2,5 segundos de vídeo en una muestra de 3 segundos. |
| Amarillo | Se decodifica parte del vídeo, aumentan los bytes descargados por el motor o progresa el búfer, sin confirmar la muestra completa. |
| Rojo | La prueba acaba sin vídeo ni progreso útil, o el proxy devuelve un rechazo del contenido (400/404/410). |
| Gris | Sin comprobar, motor/proxy no disponible, límite de conexiones u otro fallo de infraestructura. |

El verde acredita una muestra reproducible desde el servidor, no disponibilidad
futura, ausencia de cortes a largo plazo ni compatibilidad con todos los clientes.
El rojo indica un fallo durante esta prueba, no una imposibilidad permanente.
No se deduce disponibilidad del número de peers ni de un simple HTTP 200.

## Ejecución y progreso

El servidor obtiene el subgrupo desde `/aio`, igual que el catálogo. No acepta
URLs ni IDs arbitrarios del navegador. Deduplica IDs y ejecuta una sola prueba
a la vez, con un solo trabajo global compartido por todos los dispositivos.

`webplayer/video-probe.js` abre `/content_id/<id>/stream.ts`, la misma salida
HTTPAceProxy que utiliza el reproductor. Envía la respuesta a FFmpeg por stdin,
decodifica vídeo con un hilo y descarta la salida: no guarda segmentos ni
transcodifica archivos. El límite total es 30 segundos por canal; al terminar
cierra la petición y el decodificador. Si FFmpeg no sale, se fuerza su cierre
tras un segundo adicional.

Las estadísticas pasivas de esa sesión se consultan a través de
`/statplugin?action=stream_status&content_id=<id>`. El proxy verifica que el motor
responde y devuelve únicamente observaciones recientes del ID pedido.
`AceClient` conserva el último STATUS y el progreso del búfer sin cambiar su
respuesta anterior. No se abre otra sesión para medir peers ni se llama a
`GetSTATUS` para esta consulta. La conexión ordinaria del proxy sigue gobernando
la sesión y sus límites, incluida la reutilización de broadcasts ya abiertos. Cada
petición resuelve los metadatos con una conexión propia que se cierra al terminar
la consulta. La desconexión del checker no cierra conexiones de otros clientes.
Los fallos de consulta del motor se devuelven como 502, sin confundirlos con un
contenido inexistente.

El reproductor espera hasta 45 segundos para generar la lista HLS y el navegador
hasta 50 segundos para recibir sus cabeceras, dando margen al arranque del motor
(limitado a 30 segundos por el proxy) y a la creación de los primeros segmentos.

Cada resultado se publica inmediatamente, sin esperar al lote completo. La UI
consulta el estado cada segundo, indica el canal actual, muestra progreso
provisional en amarillo/verde y conserva los resultados anteriores. Los botones
siguen operativos durante las consultas de progreso.

**Cancelar** aborta la petición actual y el proceso FFmpeg, no empieza más
canales y conserva resultados completos y evidencia parcial útil. Si la prueba
interrumpida no obtuvo evidencia, no sustituye el resultado anterior ni inventa
un rojo. No se envía una parada global al motor. Se puede cancelar desde otro
dispositivo; cambiar de vista o cerrar el navegador no cancela el trabajo.

Los resultados son temporales en memoria, con caché de dos minutos por ID
(15 segundos para errores). Las mediciones antiguas conservan color y hora,
atenuadas y marcadas como anteriores. Se eliminan después de una hora y se
pierden al reiniciar el webplayer. No se reanudan trabajos tras un reinicio.

## Instalación

Se deben reconstruir `httproxy` y `webplayer`. Se modifican el plugin statplugin
y el lector de STATUS dentro del submódulo; no se actualiza su revisión upstream.
Se conservan sus cambios locales previos y los volúmenes de fuentes/favoritos.
El motor no necesita recrearse.

El antiguo directorio y servicio `peer-checker`, puerto 8889 y targets
`peer-up`/`peer-logs` se retiran. Si queda un contenedor antiguo, retirar solo
ese contenedor, sin borrar volúmenes.

## Validación

```sh
node --check webplayer/server.js
node --check webplayer/peer-checks.js
node --check webplayer/video-probe.js
node --check webplayer/public/js/app.js
node --test webplayer/peer-checks.test.js webplayer/video-probe.test.js webplayer/shared-state.test.js
python3 -m unittest discover -s httproxy/tests -p test_peer_checks.py
python3 -m unittest discover -s httproxy/tests -p test_stream_status.py
python3 -m py_compile httproxy/aceclient/aceclient.py httproxy/plugins/statplugin_plugin.py
docker compose config --quiet
docker compose -f docker-compose.dev.yml config --quiet
```

Las pruebas de vídeo usan FFmpeg real y MPEG-TS sintético servido por HTTP.
Las de navegador comprueban escritorio/móvil, verde visible antes de finalizar
el lote, progreso amarillo, cancelación desde otro dispositivo, conservación de
resultados y distinción entre contenido ausente e infraestructura no disponible.
Estas pruebas sintéticas se distinguen de las comprobaciones de canales reales.
