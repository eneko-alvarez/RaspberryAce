# /// script
# requires-python = ">=3.10"
# dependencies = ["beautifulsoup4>=4.12,<5"]
# ///

import argparse
import ipaddress
import json
import re
import socket
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from urllib.parse import urljoin, urlsplit, urlunsplit

from bs4 import BeautifulSoup


HORA = re.compile(r"\(\d{1,2}:\d{2}\)")


def destino_publico(url):
    if any(ord(caracter) < 32 for caracter in url) or "\\" in url:
        raise ValueError("URL inválida")
    destino = urlsplit(url)
    if (destino.scheme not in ("http", "https") or not destino.hostname
            or destino.username is not None or destino.password is not None):
        raise ValueError("Se requiere una URL HTTP o HTTPS pública sin credenciales")
    host = destino.hostname.encode("idna").decode("ascii")
    puerto = destino.port or (443 if destino.scheme == "https" else 80)
    direcciones = list(dict.fromkeys(
        ipaddress.ip_address(info[4][0])
        for info in socket.getaddrinfo(host, puerto, type=socket.SOCK_STREAM)
    ))
    if any(not ip.is_global or ip.is_multicast for ip in direcciones):
        raise ValueError("La URL debe apuntar a una dirección pública")
    if ":" in host:
        host = f"[{host}]"
    ips = ",".join(f"[{ip}]" if ip.version == 6 else str(ip) for ip in direcciones)
    url = urlunsplit((destino.scheme, f"{host}:{puerto}", destino.path, destino.query, ""))
    return url, f"{host}:{puerto}:{ips}"


def leer_html(url):
    for _ in range(6):
        url, destino = destino_publico(url)
        respuesta = subprocess.run(
            [
                "curl", "--disable", "--proto", "=http,https", "--noproxy", "*", "--globoff",
                "--resolve", destino,
                "--fail", "--silent", "--show-error",
                "--max-time", "15", "--max-filesize", "8000000",
                "--write-out", "\n%{redirect_url}\n%{url_effective}\n%{content_type}",
                "--", url,
            ],
            capture_output=True,
        )
        if respuesta.returncode:
            raise OSError(respuesta.stderr.decode(errors="replace").strip())
        cuerpo, redireccion, url_final, tipo = respuesta.stdout.rsplit(b"\n", 3)
        if redireccion:
            url = redireccion.decode()
            continue
        if tipo.split(b";", 1)[0] not in (b"text/html", b"application/xhtml+xml"):
            raise ValueError("La respuesta no es HTML")
        return BeautifulSoup(cuerpo, "html.parser"), url_final.decode()
    raise ValueError("Demasiadas redirecciones")


def extraer_partidos(portada, url_portada):
    for tarjeta in portada.select(".sppb-addon-article"):
        enlace = tarjeta.select_one(".uk-article-title a[href]")
        if enlace is None:
            continue
        titulo = enlace.get_text().strip()
        if not HORA.search(titulo):
            continue
        categoria = tarjeta.select_one(".sppb-meta-category")
        yield {
            "partido": titulo,
            "categoria": categoria.get_text().strip() if categoria else "",
            "url_partido": urljoin(url_portada, enlace["href"]),
            "opciones": {},
        }


def es_imagen_de_retransmision(imagen):
    if imagen.get("alt", "").strip().lower() == "altvo":
        return True
    # Algunos src incluyen un fragmento añadido por Joomla.
    return urlsplit(imagen.get("src", "")).path.endswith("/altvo.webp")


def extraer_opciones(ficha, url_ficha):
    opciones = {}
    for enlace in ficha.select("a[href]"):
        href = enlace["href"].strip()
        if href and any(es_imagen_de_retransmision(img) for img in enlace.find_all("img")):
            opciones[f"opcion {len(opciones) + 1}"] = urljoin(url_ficha, href)
    return opciones


def cargar_opciones(partido):
    try:
        ficha, url_ficha = leer_html(partido["url_partido"])
        partido["opciones"] = extraer_opciones(ficha, url_ficha)
    except (OSError, ValueError) as error:
        partido["error"] = str(error)
    return partido


def main():
    parser = argparse.ArgumentParser(description="Extrae partidos y enlaces de Tiroalpalo")
    parser.add_argument("url", help="URL de la portada")
    args = parser.parse_args()
    try:
        portada, url_portada = leer_html(args.url)
    except (OSError, ValueError) as error:
        print(f"Error al consultar la portada: {error}", file=sys.stderr)
        return 1

    with ThreadPoolExecutor(max_workers=5) as executor:
        partidos = list(executor.map(cargar_opciones, extraer_partidos(portada, url_portada)))
    print(json.dumps(partidos, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
