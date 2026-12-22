# Televisores: LG y Google TV

`http://<raspberry>:8890/tv/` es la página para tele: a pantalla completa y solo
con el mando. Las apps no contienen nada más que un lanzador que la abre, así que
los cambios de la página llegan sin reinstalar.

| Mando | Viendo un canal | En la lista |
| --- | --- | --- |
| ↑ ↓ | Canal anterior / siguiente, saltando los que no tienen señal | Moverse |
| OK o → | Opciones: canales, favorito, cambiar fuente, idioma | OK: ver ese canal. →: volver a los canales |
| ← | Abrir la lista | Ir a categorías |
| Números, CH+ CH− | Ir a un canal, zapear | CH: página |
| Atrás | Dos veces, salir | Cerrar la lista |

Se abre en la lista de canales y no reproduce nada hasta elegir uno. Al salir o cambiar de app se libera la emisión.
VOD, Links y las secciones ocultas solo están en la web.

## Generar las apps

```sh
tv-apps/build.sh http://<ip de la raspberry>:8890
```

Se pueden dar varias direcciones; el lanzador usa la primera que contesta. El
resultado queda en `.local/tv-apps/` y se descarga desde `/apps/`. La clave de firma
está en `.local/tv-signing/`: sin ella no se puede actualizar la app de Google TV,
hay que desinstalarla antes.

## Instalar en LG (webOS)

1. En la tele, instalar «Developer Mode» desde LG Content Store y entrar con una
   cuenta de desarrollador de LG (gratuita).
2. Activar «Dev Mode Status» (la tele se reinicia), abrirla otra vez y activar «Key Server».
3. Con la clave de seis caracteres que muestra:

```sh
tv-apps/install-lg.sh <ip de la tele> <clave>
```

LG borra las apps de desarrollador cuando se agota la sesión (1.000 horas, unos 41
días). La Raspberry la renueva sola.

### Renovación automática

Hay dos contadores: el del servidor de LG y el de la propia tele, que no se entera de
las renovaciones del primero (comprobado en una webOS 4.10). Se renuevan los dos:

- `tv-apps/lg-session.sh`, cada minuto: cada tres semanas pulsa **Extend** en la app
  Developer Mode de la tele, justo al encenderla. Se ve unos segundos y después se abre
  AceStream. Si quedan menos de 5 días lo hace en cuanto la tele esté encendida, aunque
  se esté viendo algo. También recoge el código de sesión la primera vez, sin mostrar nada.
- `scripts/renew-lg-devmode.py`, cada día a las 11:30: renueva una vez por semana en el
  servidor de LG, sin necesitar la tele.

Si algo falla avisa por ntfy (`personal-alerts`) y lo reintenta cada día. Además hay un
recordatorio 3 días y 1 día antes de que caduque cualquiera de los dos.

```sh
scripts/renew-lg-devmode.py --status       # qué sabe
tv-apps/lg-session.sh --now                # pulsar Extend ahora
scripts/renew-lg-devmode.py --extended     # se ha pulsado Extend en la tele
journalctl -t lg-devmode                   # registro
python3 scripts/renew_lg_devmode_test.py   # pruebas
```

El servicio de LG que usa no está documentado y puede dejar de funcionar. El estado y el
código están en `.local/tv-signing/`. Tras reinstalar con `install-lg.sh` todo vuelve a
empezar solo.

## Instalar en Google TV / Chromecast

1. Instalar «Downloader» desde Google Play y darle permiso para instalar apps
   desconocidas (Ajustes, Aplicaciones, Seguridad y restricciones).
2. Abrir en ella `http://<raspberry>:8890/apps/acestream-tv.apk`.

## Código

- `webplayer/public/tv/`: página y estilos. `webplayer/tv/tv.js`: manejo con el mando.
- `webplayer/tv/build.js` la une con `common.js` y `player.js` y la convierte para
  Chromium 53, el navegador de webOS 4. Se ejecuta al construir la imagen.
- En esos archivos no vale cualquier función moderna: las que faltan se añaden en
  `webplayer/tv/polyfills.js`. En el CSS no hay `gap` en flex, `grid` ni `inset`.
