# TV: canales, fuentes y sintonización

## Uso

Se elige un canal, no un enlace. El servidor junta todas las fuentes del mismo
canal, prueba cuatro a la vez y pone la primera que da imagen. Si se corta,
espera a que vuelva y a la vez busca otra. «Cambiar fuente» busca una distinta y mantiene la
imagen actual mientras tanto (25 segundos como máximo).

| Tecla | Acción |
| --- | --- |
| Números | Ir a ese canal |
| ↑ ↓ / RePág AvPág | Canal anterior / siguiente de la lista visible |
| ← / → | Retroceder 10 segundos / volver al directo |
| F, M, S | Pantalla completa, silencio, cambiar fuente |
| A | Siguiente pista de audio, si hay varias |
| G | Lista de canales en pantalla completa |
| / | Buscar |
| Esc | Cerrar la lista o apagar |

El puntero y los controles se ocultan a los 2,5 segundos sin movimiento.

La versión para televisores está en `/tv/`: ver [TV_APPS.md](TV_APPS.md).

## Piezas (`webplayer/`)

- `playlist.js`: descarga y lee la lista `/aio` del proxy.
- `channel-guide.js`: agrupa los enlaces en canales. La tabla `DIAL` fija número,
  nombre, logotipo y alias; lo que no está en ella aparece en «Más canales».
  Para añadir un canal numerado o corregir una agrupación, se edita esa tabla.
- `tuner.js`: carrera entre fuentes, cambio de fuente y cierre de emisiones sin público.
- `hls-stream.js`: un proceso ffmpeg por fuente abierta.
- `source-health.js`: recuerda qué enlaces y qué listas funcionan
  (`/data/source-health.json`) para empezar por ellos.
- `signal-scan.js`: «Comprobar señal». Además revisa los favoritos al abrir la TV
  (web o tele), dos fuentes a la vez, como mucho una vez cada tres horas y solo si
  nadie está viendo nada. Con la página abierta no se repite, y sin nadie delante
  o en el VOD no se comprueba nada.

«Links» es una sección más de la guía web (`public/js/links.js`): la agenda de
partidos se lee al entrar y se conserva diez minutos.

`PROXY_SLOTS` (5) debe coincidir con `MAX_CONCURRENT_CHANNELS` del proxy.
`RACE_WIDTH` (4) es cuántas fuentes se prueban a la vez: con 8 el motor se
satura y fallan enlaces buenos.

## Secciones ocultas

La rueda de la cabecera elige qué secciones se ocultan, para todos los dispositivos.
Sus canales desaparecen de la tele y, en la web, de las listas, el buscador, los
números y los favoritos; quedan reunidos en el grupo «.» de «Más canales».
Es discreción, no control de acceso: cualquiera en la red puede abrir la web.

No se guarda historial de canales vistos.

## Cortes

A los 5 segundos con la imagen congelada se buscan otras fuentes sin cerrar la
actual: gana la primera que dé imagen. Si nada responde, a los 15 segundos se
cierra la conexión y se vuelve a abrir. Una fuente solo cuenta como fallida si
hubo que sustituirla.

## Memoria de fuentes

Cada enlace guarda su porcentaje de acierto. Los resultados nuevos quitan peso a
los viejos (15 % cada uno) y todos pierden la mitad en una semana, así que un
fallo suelto apenas cuenta y un cambio duradero se aprende en pocos intentos.
Un enlace sin historial parte de la media de su lista. Se olvida a los 30 días.

## Tipos de ID

AceStream distingue `content_id` e `infohash`; pedir uno como el otro nunca da
vídeo. AcePL publica infohash. New Loop los mezcla sin avisar: si el ID está en
AcePL se trata como infohash, y si no, se prueban las dos formas. Lo mismo con
los IDs pegados en el buscador.

El motor suele responder 502 la primera vez que se le pide un infohash, mientras
busca sus datos. Por eso ese error se reintenta una vez antes de contar como fallo.
También se queda colgado a veces al abrir un enlace bueno: si a los 9 segundos no hay
imagen y el enlace (o su lista) suele funcionar, se cierra y se vuelve a abrir, hasta dos veces.

## Audio

Las pistas se leen al abrir la fuente. El botón de idioma solo aparece si hay más
de una. Al cambiar se abre otra copia con esa pista y se sustituye al estar lista.

## Señal

- Punto verde: alguna fuente dio imagen en las últimas tres horas.
- «Sin señal»: todas fallaron en ese plazo. Se puede intentar igualmente.
- Sin marca: no se ha comprobado.

Un canal cuyas fuentes están todas caídas no se puede ver, sea cual sea su número.

## Volver a la v1

```sh
git checkout v1 && git submodule update
docker compose cp webplayer:/data/shared-state.json.v1 /tmp/shared-state.json
docker compose cp /tmp/shared-state.json webplayer:/data/shared-state.json
docker compose up -d --build webplayer
```

## Pruebas

```sh
node --test webplayer/*.test.js
```
