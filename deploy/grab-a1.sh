#!/usr/bin/env bash
# Run in Oracle Cloud Shell. Keeps trying to create the free Arm server until Oracle has capacity.
# Needs the poker-pros-vcn network (public subnet) from deploy/ORACLE.md step 2.
C=$OCI_TENANCY
OCPUS="${OCPUS:-2}"; MEM="${MEM:-12}"
[ -f ~/.ssh/poker ] || ssh-keygen -t ed25519 -N '' -f ~/.ssh/poker -q
SUBNET=$(oci network subnet list --compartment-id "$C" --all \
  --query 'data[?"prohibit-public-ip-on-vnic"==`false`].id | [0]' --raw-output)
IMAGE=$(oci compute image list --compartment-id "$C" --operating-system "Canonical Ubuntu" \
  --operating-system-version "24.04" --shape VM.Standard.A1.Flex \
  --sort-by TIMECREATED --sort-order DESC --query 'data[0].id' --raw-output)
ADS=$(oci iam availability-domain list --compartment-id "$C" --query 'data[].name' --raw-output | tr -d '[]", ')
if [ -z "$SUBNET" ] || [ "$SUBNET" = null ]; then echo "No public subnet found - create the VCN first."; exit 1; fi
n=0
while true; do
  for AD in $ADS; do
    n=$((n+1)); echo "Try $n in $AD..."
    if OUT=$(oci compute instance launch --compartment-id "$C" --availability-domain "$AD" \
        --shape VM.Standard.A1.Flex --shape-config "{\"ocpus\":$OCPUS,\"memoryInGBs\":$MEM}" \
        --image-id "$IMAGE" --subnet-id "$SUBNET" --assign-public-ip true \
        --display-name poker-pros --ssh-authorized-keys-file ~/.ssh/poker.pub 2>&1); then
      echo "CREATED! Check Compute -> Instances for the public IP."; exit 0
    fi
    grep -qiE 'capacity|TooManyRequests|InternalError' <<<"$OUT" || { echo "$OUT"; exit 1; }
  done
  sleep 60
done
