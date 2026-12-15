#!/usr/bin/env bash
set -euo pipefail
if [[ $# -ne 1 ]]; then echo 'Usage: install-nautilus-action.sh /absolute/path/to/Lyra.AppImage' >&2; exit 1; fi
lyra_executable=$(realpath "$1")
if [[ ! -x "$lyra_executable" ]]; then echo 'Lyra executable is not executable' >&2; exit 1; fi
lyra_actions="${XDG_DATA_HOME:-$HOME/.local/share}/nautilus/scripts"
mkdir -p "$lyra_actions"
# The configured executable is written as a shell-quoted literal.
printf '#!/usr/bin/env bash\nfor file in "$@"; do [[ "$file" = /* ]] || file="$PWD/$file"; files+=("$file"); done\nexec %q -- "${files[@]}"\n' "$lyra_executable" > "$lyra_actions/Send with Lyra"
chmod 755 "$lyra_actions/Send with Lyra"
echo 'Installed Nautilus Scripts → Send with Lyra.'
