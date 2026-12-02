# HAProxy (bilanciatore del database) con gli aggiornamenti di sicurezza di Alpine applicati: l'immagine ufficiale
# può restare indietro sui pacchetti di sistema (OpenSSL, BusyBox) anche all'ultima versione di HAProxy.
# Versione fissata: la aggiorna Dependabot con una pull request verificata da CI e scansione.
FROM haproxy:3.2.28-alpine
# l'immagine ufficiale gira come utente haproxy: root solo per l'aggiornamento, poi si torna come prima
USER root
RUN apk upgrade --no-cache
USER haproxy
