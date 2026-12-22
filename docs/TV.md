# TV: canales, fuentes y sintonización

## Uso

Se elige un canal, no un enlace. El servidor junta todas las fuentes del mismo
canal, prueba cuatro a la vez y pone la primera que da imagen. Si se corta,
busca otra sin intervención. «Cambiar fuente» busca una distinta y mantiene la
imagen actual mientras tanto (25 segundos como máximo).

| Tecla | Acción |
| --- | --- |
| Números | Ir a ese canal |
| ↑ ↓ / RePág AvPág | Canal anterior / siguiente de la lista visible |
| ← / → | Retroceder 10 segundos / volver al directo |
| F, M, S | Pantalla completa, silencio, cambiar fuente |
| G | Lista de canales en pantalla completa |
| / | Buscar |
| Esc | Cerrar la lista o apagar |

El puntero y los controles se ocultan a los 2,5 segundos sin movimiento.

## Piezas (`webplayer/`)

- `playlist.js`: descarga y lee la lista `/aio` del proxy.
- `channel-guide.js`: agrupa los enlaces en canales. La tabla `DIAL` fija número,
  nombre, logotipo y alias; lo que no está en ella aparece en «Más canales».
  Para añadir un canal numerado o corregir una agrupación, se edita esa tabla.
- `tuner.js`: carrera entre fuentes, cambio de fuente y cierre de emisiones sin público.
- `hls-stream.js`: un proceso ffmpeg por fuente abierta.
- `source-health.js`: recuerda qué enlaces y qué listas funcionan
  (`/data/source-health.json`) para empezar por ellos.
- `signal-scan.js`: «Comprobar señal». Además revisa favoritos y vistos hace poco
  cada 30 minutos, solo si nadie está viendo nada.

`PROXY_SLOTS` (5) debe coincidir con `MAX_CONCURRENT_CHANNELS` del proxy.
`RACE_WIDTH` (4) es cuántas fuentes se prueban a la vez: con 8 el motor se
satura y fallan enlaces buenos.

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
