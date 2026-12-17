#!/bin/sh
# Assemble just the native dependencies used by the engines and entry point.
# Preserve package records and copyrights for vulnerability and license review.
set -eu
root=/runtime
mkdir -p "$root"/bin "$root"/etc "$root"/var/lib/dpkg "$root"/usr/share/doc "$root"/tmp
chmod 1777 "$root"/tmp
cp -L /bin/dash "$root"/bin/sh
cp -L /bin/cat "$root"/bin/cat
cp -L /etc/os-release /etc/debian_version /etc/nsswitch.conf "$root"/etc/
case "$(dpkg --print-architecture)" in
  amd64) loader=/lib64/ld-linux-x86-64.so.2 ;;
  arm64) loader=/lib/ld-linux-aarch64.so.1 ;;
  *) exit 1 ;;
esac
cp --parents -L "$loader" "$root"
for so in libc.so.6 libm.so.6 libdl.so.2 librt.so.1 libpthread.so.0 libgcc_s.so.1 libstdc++.so.6; do
  cp --parents -L /lib/*-linux-gnu/"$so" "$root"
done
for package in libc6 libgcc-s1 libstdc++6 coreutils dash; do
  dpkg-query -s "$package" >> "$root"/var/lib/dpkg/status
  echo >> "$root"/var/lib/dpkg/status
  cp --parents -L "/usr/share/doc/$package/copyright" "$root"
done
dpkg-deb -f /tmp/sf.deb >> "$root"/var/lib/dpkg/status
echo 'Status: install ok installed' >> "$root"/var/lib/dpkg/status
