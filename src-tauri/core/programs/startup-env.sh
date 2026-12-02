
if [ -n "${PELLO_STARTUP_ENV-}" ]; then
  __pello_env="$PELLO_STARTUP_ENV"
  unset PELLO_STARTUP_ENV

while IFS= read -r -d '' __pello_entry; do
  export "$__pello_entry"
done < <(printf %s "$__pello_env" | base64 -d)
unset __pello_env __pello_line __pello_entry

fi
