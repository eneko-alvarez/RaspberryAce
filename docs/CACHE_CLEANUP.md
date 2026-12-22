# Limpieza de caché de AceStream

La tarea `/etc/cron.d/acestream-cache-cleanup` se evalúa diariamente a las
04:30, hora local de la Pi. El marcador
`/var/lib/acestream-cache-cleanup/last-success` permite una limpieza cada
14 días como mínimo. Si hay archivos de caché abiertos, se aplaza al día
siguiente. Los fallos no actualizan el marcador.

Solo se eliminan archivos regulares `live.<40 caracteres hex>.<número>` de
`/srv/ace/.ACEStream/.acestream_cache`, con modificación y cambio de metadatos
de más de 48 horas. No se siguen enlaces ni se borran subdirectorios,
configuración o bases de datos. No se reinicia ni detiene el motor.
Se inspeccionan descriptores abiertos antes de limpiar y antes de cada
borrado; si esa inspección falla, no se continúa. Esta comprobación reduce
el riesgo, pero no constituye un bloqueo coordinado con el motor: existe
una pequeña ventana entre comprobar y borrar. El margen de 48 horas evita
seleccionar los segmentos recientes habituales de una reproducción.
La inspección se ejecuta como root en el host: el contenedor restringe
la lectura de algunos descriptores de su proceso principal. Se obtiene
el PID mediante Docker y se accede únicamente a su carpeta de caché a
través de `/proc/<pid>/root`, sin depender de rutas internas de containerd.

Instalación en esta Pi: scripts propiedad de root en
`/usr/local/libexec/acestream-cache-{cleanup,worker}.py`. El script del
repositorio es la fuente revisable; cron no ejecuta archivos editables
por el usuario. El marcador inicial se establece al instalar para que la
primera limpieza sea elegible dentro de 14 días. Cron registra la salida
en syslog usando `logger -t acestream-cache-cleanup`; consultar con
`journalctl -t acestream-cache-cleanup`.

Simulación sin borrar ni actualizar el marcador:

```sh
sudo /usr/local/libexec/acestream-cache-cleanup.py --dry-run
```

Desactivar: retirar `/etc/cron.d/acestream-cache-cleanup`.
La periodicidad quincenal no impone un máximo de tamaño: la caché puede
crecer entre ejecuciones. Tampoco se eliminan segmentos de las últimas 48
horas aunque su volumen sea elevado.
