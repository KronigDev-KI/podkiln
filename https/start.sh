#!/bin/sh
# Caddy has no port ranges in addresses, so the list is written out here.
set -eu
pods=$(seq "${PODKILN_POD_PORTS%-*}" "${PODKILN_POD_PORTS#*-}" | sed "s|.*|https://$PODKILN_HOST:&|" | paste -sd, - | sed 's/,/, /g')
cat > /tmp/Caddyfile <<CADDY
{
	auto_https disable_redirects
	skip_install_trust
	# Browsers do not name the host when it is a plain IP address.
	default_sni $PODKILN_HOST
}
https://$PODKILN_HOST {
	tls internal
	reverse_proxy podkiln:7070 {
		flush_interval -1
	}
}
$pods {
	tls internal
	reverse_proxy podkiln:{http.request.port} {
		flush_interval -1
	}
}
CADDY
exec caddy run --config /tmp/Caddyfile
