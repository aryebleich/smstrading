#!/usr/bin/env bash
# Runs in GitHub Actions with your Oracle API key (OCI_CLI_* env vars). For the ONE
# instance in OCI_INSTANCE_ID it:
#   1. finds the public IP address
#   2. opens ports 80 and 443 for that instance only, using its own network
#      security group "smstrading-web" (shared security lists, and therefore your
#      other servers, are never modified)
# Prints the IP on stdout. Running it again changes nothing that is already set.
set -euo pipefail

NSG_NAME=smstrading-web
: "${OCI_INSTANCE_ID:?OCI_INSTANCE_ID is required}"

log() { echo "==> $*" >&2; }
die() { echo "::error::$*" >&2; exit 1; }
trap 'echo "::error::An Oracle API call failed (oci-prepare.sh line $LINENO). The Oracle error is shown above." >&2' ERR
# The CLI prints nothing at all for an empty list; normalise that to {"data":[]}.
ocij() {
  local out
  out=$(oci "$@") || return 1
  if [[ -z $out ]]; then echo '{"data":[]}'; else echo "$out"; fi
}

instance=$(ocij compute instance get --instance-id "$OCI_INSTANCE_ID") ||
  die "Could not read the instance. Check OCI_INSTANCE_ID and the API key secrets (OCI_CLI_USER, OCI_CLI_TENANCY, OCI_CLI_FINGERPRINT, OCI_CLI_KEY_CONTENT, OCI_CLI_REGION)."
compartment=$(jq -r '.data["compartment-id"]' <<<"$instance")
log "Instance: $(jq -r '.data["display-name"]' <<<"$instance") ($(jq -r '.data["lifecycle-state"]' <<<"$instance"))"
[[ $(jq -r '.data["lifecycle-state"]' <<<"$instance") == RUNNING ]] || die "The instance is not running. Start it in the Oracle console first."

vnic=$(ocij compute instance list-vnics --instance-id "$OCI_INSTANCE_ID" --all |
  jq -c '([.data[] | select(.["is-primary"] == true)] + .data)[0] // empty')
[[ -n $vnic ]] || die "The instance has no network card (VNIC)."
ip=$(jq -r '.["public-ip"] // empty' <<<"$vnic")
[[ -n $ip ]] || die "The instance has no public IP address. Assign one in the Oracle console (instance > Attached VNICs > IPv4 addresses)."
vnic_id=$(jq -r '.id' <<<"$vnic")
vcn=$(ocij network subnet get --subnet-id "$(jq -r '.["subnet-id"]' <<<"$vnic")" | jq -r '.data["vcn-id"]')

nsg=$(ocij network nsg list --compartment-id "$compartment" --vcn-id "$vcn" --display-name "$NSG_NAME" --lifecycle-state AVAILABLE --all | jq -r '.data[0].id // empty')
if [[ -z $nsg ]]; then
  log "Creating network security group $NSG_NAME"
  nsg=$(ocij network nsg create --compartment-id "$compartment" --vcn-id "$vcn" --display-name "$NSG_NAME" \
    --wait-for-state AVAILABLE | jq -r '.data.id')
fi

rules=$(ocij network nsg rules list --nsg-id "$nsg" --all)
for port in 80 443; do
  if ! jq -e --argjson p "$port" 'any(.data[]; .direction == "INGRESS" and .protocol == "6"
        and .source == "0.0.0.0/0" and .["tcp-options"]["destination-port-range"].min == $p)' <<<"$rules" >/dev/null; then
    log "Opening port $port"
    ocij network nsg rules add --nsg-id "$nsg" --security-rules "$(jq -cn --argjson p "$port" '[{
      direction: "INGRESS", protocol: "6", source: "0.0.0.0/0", sourceType: "CIDR_BLOCK", isStateless: false,
      description: "smstrading web", tcpOptions: { destinationPortRange: { min: $p, max: $p } } }]')" >/dev/null
  fi
done

if ! jq -e --arg n "$nsg" '(.["nsg-ids"] // []) | index($n)' <<<"$vnic" >/dev/null; then
  log "Attaching $NSG_NAME to this instance only"
  ocij network vnic update --vnic-id "$vnic_id" --force \
    --nsg-ids "$(jq -c --arg n "$nsg" '(.["nsg-ids"] // []) + [$n]' <<<"$vnic")" >/dev/null
fi

log "Ports 80 and 443 are open for $ip"
echo "$ip"
