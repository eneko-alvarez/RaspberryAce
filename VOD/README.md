# VOD

Catálogo de TMDb con el vídeo incrustado desde páginas ajenas a este servicio.
Está en la web (`/#vod` y `/vod/<movie|tv>/<id de TMDb>`), no en la app de la tele.

## Fuentes

Se configuran en `.env`, no en el repositorio:

```env
VOD_PROVIDER_BASE_URL='https://principal.example.com/?startAt={t}&autonext=1'
VOD_FALLBACK_URLS='https://segunda.example.com/?sub=es&autoplay=1&t={t},https://tercera.example.com'
```

Todas usan las mismas direcciones, con el ID de TMDb (`webplayer/vod-sources.js`):

```
/embed/movie/<id>
/embed/tv/<id>/<temporada>/<episodio>
```

Las opciones de cada una van en su dirección, y `{t}` es el segundo en el que
empezar. Solo las que cada una documente.

La principal es `vidsrc.sh` ([documentación](https://vidsrc.sh/vidsrc/docs)).
`vidsrc.mov` enseña el mismo reproductor dentro de otro marco que no deja pasar
las órdenes y falla si recibe opciones.

Un título nuevo empieza siempre por la principal. Se pasa a la siguiente cuando
la fuente avisa de que no lo tiene, o con «Cambiar fuente». Después se
recuerda la última que se usó con ese título. Si no queda ninguna: «No disponible».

Una fuente avisa con `postMessage` desde su marco. Se entienden estos mensajes:

| Mensaje | Efecto |
| --- | --- |
| `{type:'MEDIA_NOT_FOUND'}` | Siguiente fuente |
| `{type:'PLAYER_EVENT', data:{player_status, player_progress, player_duration, player_info}}` | Minuto, final y cambio de episodio (vidsrc) |
| `{type:'PLAYER_EVENT', data:{event:'error'}}` | Siguiente fuente, si aún no se veía nada |
| `{type:'PLAYER_EVENT', data:{event, currentTime, duration, season, episode}}` | Lo mismo (KeepFast) |
| `{type:'MEDIA_DATA', data:{<id>:{progress, show_progress}}}` | Minuto |

Algunas fuentes enseñan su propio «no disponible» sin avisar. Si han cargado y a
los 6 segundos no han dicho nada, se resalta «Cambiar fuente».

El primer play dentro del marco lo tiene que pulsar una persona: vidsrc solo
arranca sin él desde un dominio propio. Después ya no hace falta: `autonext=1`
pasa al siguiente, y elegir otro episodio manda `TV_SET` al reproductor abierto
(si no contesta en 2,5 s, se carga de nuevo).

Con una fuente que no dice nada no se sabe si tiene el título ni por qué minuto
va: se apunta el episodio al minuto de abrirlo, y se da por visto si la página
sigue abierta lo que dura.

No se puede usar `sandbox` en el marco para evitar las ventanas de publicidad:
las fuentes lo detectan y no reproducen.

## Lo visto

`webplayer/vod-library.js` guarda en `/data/vod-library.json` una entrada por
título (episodio, minuto, fuente, episodios vistos) y la lista de pendientes. Es
común a todos los dispositivos. `GET /api/vod/library` lo devuelve y
`POST /api/vod/library/<progress|complete|listed|pending>` lo cambia.

Las marcas de visto son automáticas. Un episodio cuenta como visto al 93 % o al
pulsar «Siguiente episodio», y la serie pasa al siguiente, también de temporada. Si aún no se ha estrenado, no aparece en «Seguir viendo» hasta ese día.
