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

Al encender pone el último canal, que se guarda solo en esa tele. Al salir o cambiar de app se libera la emisión.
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

LG desinstala las apps de desarrollador cuando se agota el tiempo de sesión que
enseña esa app. Se renueva desde ella misma con «Extend».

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
